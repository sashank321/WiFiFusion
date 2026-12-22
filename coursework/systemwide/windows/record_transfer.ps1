#Requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Manifest,
    [Parameter(Mandatory)][ValidateSet('single','bonded','reference')][string]$Mode,
    [Parameter(Mandatory)][ValidateRange(1,10000)][int]$Round,
    [Parameter(Mandatory)][string]$PrimaryAdapter,
    [Parameter(Mandatory)][string]$OutputDirectory,
    [string]$DownloadPath,
    [string]$GatewayLogDirectory,
    [string]$ReadySignal,
    [string]$StartSignal,
    [ValidateRange(2,7200)][int]$TimeoutSeconds = 600,
    [switch]$Fixture
)

$ErrorActionPreference = 'Stop'
$plan = Get-Content -Raw -LiteralPath $Manifest | ConvertFrom-Json
$application = [string]$plan.application
if ($application -notin 'browser','telegram','store' -or -not $plan.series -or -not $plan.primaryNetwork) {
    throw 'Supply a manifest with series, application, and primaryNetwork.'
}
if ([long]$plan.payloadBytes -le 0) { throw 'The manifest must contain the positive payload byte count.' }
$fileIds = @($plan.storeFileIds | Where-Object { $_ })
if ($application -eq 'store') {
    if ($Fixture -or -not $plan.packageVersion -or $fileIds.Count -eq 0 -or $fileIds.Count -ne @($fileIds | Sort-Object -Unique).Count) {
        throw 'A Store run needs its exact package version and unique Delivery Optimization file IDs.'
    }
    if (-not (Get-Command Get-DeliveryOptimizationStatus -ErrorAction SilentlyContinue)) {
        throw 'Get-DeliveryOptimizationStatus is required for a Store run.'
    }
} else {
    if ($plan.sha256 -notmatch '^[0-9a-fA-F]{64}$' -or -not $DownloadPath) {
        throw 'Supply the file SHA-256 and the final path used by the app.'
    }
    $DownloadPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($DownloadPath)
    if (Test-Path -LiteralPath $DownloadPath) { throw 'Use a fresh download path for this run.' }
}
if (($ReadySignal -and -not $StartSignal) -or ($StartSignal -and -not $ReadySignal)) {
    throw 'ReadySignal and StartSignal are used together.'
}
foreach ($marker in @($StartSignal, $ReadySignal) | Where-Object { $_ }) {
    if (Test-Path -LiteralPath $marker) { throw 'Use fresh benchmark marker paths.' }
}

function Get-BridgeState($Directory) {
    $path = Join-Path $Directory 'windows.log'
    $state = $null
    foreach ($line in Get-Content -LiteralPath $path) {
        if (-not $line.StartsWith('{')) { continue }
        try { $event = $line | ConvertFrom-Json } catch { continue }
        if ($event.kind -eq 'ready') { $state = $event }
        if ($event.kind -eq 'cleaned') { $state = $null }
    }
    return $state
}

function Get-Sha256($Stream) {
    $digest = [Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($digest.ComputeHash($Stream)).Replace('-','').ToLowerInvariant() }
    finally { $digest.Dispose() }
}

function Get-AdapterCounters($AdapterIds) {
    $rows = @([System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() |
        Where-Object { $_.Id -in $AdapterIds -and $_.OperationalStatus -eq 'Up' })
    foreach ($row in $rows) {
        try {
            $counters = $row.GetIPStatistics()
            [pscustomobject]@{ id = $row.Id; index = $row.GetIPProperties().GetIPv4Properties().Index;
                               received = $counters.BytesReceived; sent = $counters.BytesSent }
        } catch [System.Net.NetworkInformation.NetworkInformationException] {
            continue
        }
    }
}

function Get-NetworkProfile($AdapterIndex) {
    if ($Fixture) { return [string]$plan.primaryNetwork }
    $profiles = @(Get-NetConnectionProfile -InterfaceIndex $AdapterIndex -ErrorAction SilentlyContinue)
    if ($profiles.Count -ne 1) { throw 'Windows did not report a unique primary network profile for this adapter.' }
    return [string]$profiles[0].Name
}

function Get-ProbeRoutes {
    if ($Fixture) { return @() }
    foreach ($destination in '1.0.0.1','208.67.222.222','2606:4700:4700::1001','9000::1') {
        $route = @(Find-NetRoute -RemoteIPAddress $destination -ErrorAction SilentlyContinue |
            Where-Object { $_.DestinationPrefix })
        [pscustomobject]@{ destination = $destination; index = if ($route.Count -eq 1) { $route[0].InterfaceIndex } }
    }
}

function Get-DeliveryEvidence {
    foreach ($job in Get-DeliveryOptimizationStatus -ErrorAction Stop) {
        [pscustomobject]@{ id = [string]$job.FileId; caller = [string]$job.PredefinedCallerApplication;
            status = [string]$job.Status; bytes = [long]$job.TotalBytesDownloaded;
            size = [long]$job.FileSize; inCache = [long]$job.FileSizeInCache;
            http = [long]$job.BytesFromHttp; peers = [long]$job.BytesFromPeers;
            cacheServer = [long]$job.BytesFromCacheServer; downloadSeconds = $job.DownloadDuration.TotalSeconds }
    }
}

function Wait-ForBridgeCounters($Path, [datetime]$Ended) {
    $wait = [Diagnostics.Stopwatch]::StartNew()
    do {
        $paths = @{}
        foreach ($line in Get-Content -LiteralPath $Path -Tail 40) {
            if (-not $line.StartsWith('{')) { continue }
            try { $event = $line | ConvertFrom-Json } catch { continue }
            if ($event.kind -eq 'counters' -and ([datetimeoffset]$event.utc).UtcDateTime -ge $Ended) {
                $paths[$event.path] = $true
            }
        }
        if ($paths.Count -eq 2) { return }
        Start-Sleep -Milliseconds 200
    } while ($wait.Elapsed.TotalSeconds -lt 4)
    throw 'The gateway did not report both uplink counters after completion.'
}

$active = @([System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() |
    Where-Object { $_.Name -eq $PrimaryAdapter -and $_.OperationalStatus -eq 'Up' -and
        $_.Supports([System.Net.NetworkInformation.NetworkInterfaceComponent]::IPv4) })
if ($active.Count -ne 1) { throw 'The nominated primary adapter must be active.' }
$primaryIndex = $active[0].GetIPProperties().GetIPv4Properties().Index
$adapterIds = @($active[0].Id)
$bridge = $null
if ($Mode -eq 'bonded' -and -not $Fixture) {
    if (-not $GatewayLogDirectory) { throw 'Point the bonded run at the active gateway log directory.' }
    $bridge = Get-BridgeState $GatewayLogDirectory
    if (-not $bridge -or @($bridge.destinations).Count -ne 4) { throw 'There is no active Internet routing session in the gateway log.' }
    $binds = @{}
    foreach ($line in Get-Content -LiteralPath (Join-Path $GatewayLogDirectory 'bridge.log')) {
        if (-not $line.StartsWith('{')) { continue }
        try { $event = $line | ConvertFrom-Json } catch { continue }
        if ($event.kind -eq 'bound') { $binds[$event.path] = [int]$event.data.Index }
        if ($event.kind -in 'unavailable','binding_changed') { $binds.Remove($event.path) }
    }
    $indices = @($binds.Values | Sort-Object -Unique)
    if ($indices.Count -ne 2 -or $primaryIndex -notin $indices) { throw 'The two bridge bindings must be active and include the primary adapter.' }
    $adapterIds = @([System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() | Where-Object {
        $_.Supports([System.Net.NetworkInformation.NetworkInterfaceComponent]::IPv4) -and
            $_.GetIPProperties().GetIPv4Properties().Index -in $indices
    } | ForEach-Object Id)
}
$profile = Get-NetworkProfile $primaryIndex
if ($profile -cne [string]$plan.primaryNetwork) { throw 'The primary adapter is on a different network profile from the manifest.' }
$routes = @(Get-ProbeRoutes)
if (-not $Fixture) {
    $expectedIndex = if ($bridge) { $bridge.index } else { $primaryIndex }
    foreach ($route in $routes) {
        if ($null -eq $route.index -and -not $bridge -and $route.destination.Contains(':')) { continue }
        if ($route.index -ne $expectedIndex) { throw "The route to $($route.destination) does not use the nominated test path." }
    }
}

$OutputDirectory = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputDirectory)
if (Test-Path -LiteralPath $OutputDirectory) { throw 'Use a fresh output directory for this run.' }
New-Item -Path $OutputDirectory -ItemType Directory | Out-Null
$writer = [IO.StreamWriter]::new((Join-Path $OutputDirectory 'samples.jsonl'), $false, [Text.UTF8Encoding]::new($false))
$writer.AutoFlush = $true
$machine = [Text.Encoding]::UTF8.GetBytes([Environment]::MachineName.ToUpperInvariant())
$hasher = [Security.Cryptography.SHA256]::Create()
try { $machineId = [BitConverter]::ToString($hasher.ComputeHash($machine)).Replace('-','').ToLowerInvariant() }
finally { $hasher.Dispose() }
$result = [ordered]@{ schema = 1; environment = if ($Fixture) { 'fixture' } else { 'live' }; series = [string]$plan.series;
    application = $application; mode = $Mode; round = $Round; machine = $machineId; primaryNetwork = $profile;
    primaryIndex = $primaryIndex; adapterIds = $adapterIds; routesBefore = $routes; tunnel = $bridge;
    payloadBytes = [long]$plan.payloadBytes; expectedSha256 = [string]$plan.sha256; packageVersion = [string]$plan.packageVersion;
    storeFileIds = $fileIds; status = 'incomplete' }
$completedFile = $null

try {
    if ($StartSignal) {
        [IO.File]::WriteAllText($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($ReadySignal), 'ready')
        $signalClock = [Diagnostics.Stopwatch]::StartNew()
        while (-not (Test-Path -LiteralPath $StartSignal)) {
            if ($signalClock.Elapsed.TotalSeconds -gt $TimeoutSeconds) { throw 'The start marker did not arrive.' }
            Start-Sleep -Milliseconds 50
        }
    }
    $result.adaptersBefore = @(Get-AdapterCounters $adapterIds)
    if ($application -eq 'store') { $result.deliveryBefore = @(Get-DeliveryEvidence) }
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $result.startedUtc = [datetime]::UtcNow.ToString('o')
    if (-not $StartSignal) { Write-Host 'Recording. Start the download in the app now.' }
    $storeHistory = @{}
    do {
        $sample = [ordered]@{ elapsedMs = $clock.Elapsed.TotalMilliseconds; utc = [datetime]::UtcNow.ToString('o');
                              adapters = @(Get-AdapterCounters $adapterIds) }
        $completed = $false
        if ($application -eq 'store') {
            $sample.delivery = @(Get-DeliveryEvidence)
            foreach ($item in $sample.delivery | Where-Object { $_.id -in $fileIds }) { $storeHistory[$item.id] = $item }
            $completed = @($storeHistory.Values | Where-Object { $_.status -in 'Complete','Caching' }).Count -eq $fileIds.Count
        } elseif (Test-Path -LiteralPath $DownloadPath -PathType Leaf) {
            $sample.fileLength = (Get-Item -LiteralPath $DownloadPath).Length
            if ($sample.fileLength -gt [long]$plan.payloadBytes) { throw 'The downloaded file exceeds the expected length.' }
            if ($sample.fileLength -eq [long]$plan.payloadBytes) {
                try { $completedFile = [IO.File]::OpenRead($DownloadPath) }
                catch [IO.IOException] { $completedFile = $null }
                $completed = $null -ne $completedFile
            }
        }
        $writer.WriteLine(($sample | ConvertTo-Json -Depth 6 -Compress))
        if ($completed) { break }
        Start-Sleep -Milliseconds 200
    } while ($clock.Elapsed.TotalSeconds -lt $TimeoutSeconds)
    $result.endedUtc = $sample.utc
    $result.elapsedMs = $sample.elapsedMs
    if (-not $completed) { throw 'The download did not finish within the capture window.' }
    if ($application -ne 'store') {
        $result.actualSha256 = Get-Sha256 $completedFile
        if ($result.actualSha256 -ne $plan.sha256) { throw 'The downloaded file does not match the manifest SHA-256.' }
    }
    $result.profileAfter = Get-NetworkProfile $primaryIndex
    $result.routesAfter = @(Get-ProbeRoutes)
    if ($bridge) {
        $after = Get-BridgeState $GatewayLogDirectory
        if (-not $after -or $after.name -ne $bridge.name) { throw 'The Windows tunnel changed during the download.' }
        $bridgePath = Join-Path $GatewayLogDirectory 'bridge.log'
        Wait-ForBridgeCounters $bridgePath (([datetimeoffset]$result.endedUtc).UtcDateTime)
        Copy-Item -LiteralPath $bridgePath -Destination (Join-Path $OutputDirectory 'bridge.jsonl')
    }
    $result.status = 'captured'
} catch {
    $result.error = $_.Exception.Message
    throw
} finally {
    if ($completedFile) { $completedFile.Dispose() }
    $writer.Dispose()
    [IO.File]::WriteAllText((Join-Path $OutputDirectory 'run.json'), ($result | ConvertTo-Json -Depth 8))
}
Write-Output (Join-Path $OutputDirectory 'run.json')
