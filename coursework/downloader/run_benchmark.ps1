#Requires -Version 7.4
[CmdletBinding(DefaultParameterSetName = 'Physical')]
param(
    [Parameter(Mandatory, ParameterSetName = 'Fixture')][switch]$Fixture,
    [Parameter(Mandatory, ParameterSetName = 'Physical')][uri]$Url,
    [Parameter(Mandatory, ParameterSetName = 'Physical')][string]$Sha256,
    [Parameter(Mandatory, ParameterSetName = 'Physical')][string]$WifiA,
    [Parameter(Mandatory, ParameterSetName = 'Physical')][string]$WifiB,
    [ValidateRange(1, 20)][int]$Repeats = 3,
    [ValidateRange(64, 65536)][int]$ChunkKiB = 1024,
    [ValidateRange(1, 1800)][int]$RequestTimeoutSeconds = 45,
    [string]$OutputDirectory = (Join-Path (Split-Path -Parent $PSScriptRoot) 'work/fdbt-benchmarks')
)

$ErrorActionPreference = 'Stop'
$client = Join-Path $PSScriptRoot 'fdbt.ps1'
if (-not $Fixture) {
    $wifi = @(& $client -ListAdapters -AsObject | Where-Object Type -eq 'Wireless80211')
    $devices = @($wifi | Where-Object { $_.IPv4 -in @($WifiA, $WifiB) })
    if ($WifiA -eq $WifiB -or $devices.Count -ne 2 -or $devices[0].Index -eq $devices[1].Index) {
        $connected = @($wifi.Index | Select-Object -Unique).Count
        throw "Two active Wi-Fi adapters with distinct IPv4 addresses are required. Windows reports $connected active Wi-Fi interface(s). Run fdbt.ps1 -ListAdapters."
    }
    if ($Sha256 -notmatch '^[a-fA-F0-9]{64}$') { throw 'Use the expected SHA-256 from the origin.' }
}

$node = (Get-Command node -CommandType Application | Select-Object -First 1).Source
$inspect = Join-Path $PSScriptRoot 'inspect.mjs'
$directory = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputDirectory)
$stamp = [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss') + '-' + [Guid]::NewGuid().ToString('N').Substring(0, 8)
$session = (New-Item -ItemType Directory -Path (Join-Path $directory $stamp)).FullName
$mode = if ($Fixture) { 'loopback_fixture' } else { 'windows_pinned_ipv4' }
$server = $null
$results = [System.Collections.Generic.List[object]]::new()
$cases = @('wifi-a', 'wifi-b', 'dual')

function Save-WlanSnapshot([string]$Label) {
    # The raw command output can contain SSIDs and BSSIDs. Keep it inside the local run directory.
    $PSNativeCommandUseErrorActionPreference = $false
    $outputLines = & netsh.exe wlan show interfaces 2>&1
    @("exitCode=$LASTEXITCODE", $outputLines) | Set-Content -LiteralPath (Join-Path $session "wlan-$Label.txt")
}

try {
    if ($Fixture) {
        $serverLog = Join-Path $session 'server.jsonl'
        $serverError = Join-Path $session 'server-error.log'
        $serverScript = Join-Path $PSScriptRoot 'fixture.mjs'
        $server = Start-Process -FilePath $node -ArgumentList @(('"' + $serverScript + '"'), '127.0.0.1', '0', '16', '4') `
            -WindowStyle Hidden -PassThru -RedirectStandardOutput $serverLog -RedirectStandardError $serverError
        $waitUntil = [DateTime]::UtcNow.AddSeconds(10)
        do {
            $line = Get-Content -LiteralPath $serverLog -TotalCount 1 -ErrorAction SilentlyContinue
            if ($line -or $server.HasExited) { break }
            Start-Sleep -Milliseconds 100
        } while ([DateTime]::UtcNow -lt $waitUntil)
        if (-not $line) { throw ('Controlled server failed to start. See ' + $serverError) }
        $ready = $line | ConvertFrom-Json
        if ($ready.kind -ne 'ready') { throw 'Expected the controlled server ready event.' }
        $Url = [uri]('http://127.0.0.1:' + $ready.port + $ready.path)
        $Sha256 = $ready.sha256
        $WifiA = '127.0.0.1'
        $WifiB = '127.0.0.2'
    }

    $sources = @{ 'wifi-a' = @($WifiA); 'wifi-b' = @($WifiB); dual = @($WifiA, $WifiB) }
    Write-Host "Evidence directory: $session"
    if (-not $Fixture) { Save-WlanSnapshot 'before' }
    $plan = [ordered]@{
        mode = $mode; origin = $Url.GetLeftPart([UriPartial]::Authority); sha256 = $Sha256
        startedAtUtc = [DateTimeOffset]::UtcNow; repeats = $Repeats; chunkKiB = $ChunkKiB
        requestTimeoutSeconds = $RequestTimeoutSeconds; addresses = @($WifiA, $WifiB)
    }
    $plan | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $session 'session.json')

    for ($round = 0; $round -lt $Repeats; $round++) {
        for ($position = 0; $position -lt $cases.Count; $position++) {
            $case = $cases[($round + $position) % $cases.Count]
            $label = '{0:00}-{1}' -f ($round + 1), $case
            $target = Join-Path $session "$label.bin"
            $telemetry = Join-Path $session "$label.jsonl"
            Write-Host "`n$label"
            & $client -Url $Url -SourceIp $sources[$case] -OutputFile $target -Sha256 $Sha256 `
                -TelemetryFile $telemetry -ChunkKiB $ChunkKiB -RequestTimeoutSeconds $RequestTimeoutSeconds `
                -LoopbackFixture:$Fixture

            $json = & $node $inspect $telemetry --json
            if ($LASTEXITCODE -ne 0) { throw "Telemetry inspection failed for $label." }
            $measurement = $json | ConvertFrom-Json
            if ((Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash -ne $Sha256) {
                throw "Independent file hash check failed for $label."
            }
            $paths = @($measurement.paths)
            $allPaths = $paths.Count -eq $sources[$case].Count -and @($paths | Where-Object { $_.completedBytes -le 0 }).Count -eq 0
            $noFailures = @($paths | Where-Object { $_.failures -ne 0 }).Count -eq 0
            $pinValid = $Fixture -or @($paths | Where-Object { -not $_.winsockPinVerified }).Count -eq 0
            $overlapValid = $case -ne 'dual' -or $measurement.overlappingMs -gt 0
            $valid = $allPaths -and $noFailures -and $pinValid -and $overlapValid
            $results.Add([pscustomobject]@{
                round = $round + 1; scenario = $case; valid = $valid; bytes = $measurement.bytes
                mbps = [Math]::Round($measurement.goodputMbps, 3); seconds = [Math]::Round($measurement.transferSeconds, 3)
                overlapMs = [Math]::Round($measurement.overlappingMs, 1); sha256 = $measurement.sha256
                telemetry = [IO.Path]::GetFileName($telemetry)
            })
            $results | Export-Csv -NoTypeInformation -LiteralPath (Join-Path $session 'runs.csv')
            if (-not $valid) { Write-Warning "Excluded $label from medians. Inspect its telemetry for path participation, errors, pins, and overlap." }
        }
    }

    $summary = foreach ($case in $cases) {
        $matching = @($results | Where-Object scenario -eq $case)
        $sorted = @($matching | Where-Object valid | Select-Object -ExpandProperty mbps | Sort-Object)
        $median = if ($sorted.Count -gt 0) {
            $left = [int][Math]::Floor(($sorted.Count - 1) / 2)
            $right = [int][Math]::Floor($sorted.Count / 2)
            [Math]::Round(($sorted[$left] + $sorted[$right]) / 2, 3)
        } else { $null }
        [pscustomobject]@{ scenario = $case; validRuns = $sorted.Count; totalRuns = $matching.Count; medianMbps = $median }
    }
    $summary | Export-Csv -NoTypeInformation -LiteralPath (Join-Path $session 'medians.csv')
    $summary | Format-Table -AutoSize
    if ($Fixture) { Write-Host 'Loopback fixture timings verify the software workflow. They are not Wi-Fi speed measurements.' }
    if (@($results | Where-Object { -not $_.valid }).Count -gt 0) { throw "One or more runs failed the participation or integrity checks. Evidence: $session" }
} finally {
    if (-not $Fixture) { Save-WlanSnapshot 'after' }
    if ($null -ne $server -and -not $server.HasExited) { Stop-Process -Id $server.Id }
}
