#Requires -Version 7.4
[CmdletBinding(DefaultParameterSetName = 'Preflight')]
param(
    [Parameter(Mandatory, ParameterSetName = 'Preflight')][switch]$Preflight,
    [Parameter(Mandatory, ParameterSetName = 'Validate')][switch]$Validate,
    [Parameter(Mandatory, ParameterSetName = 'ValidateInternet')][switch]$ValidateInternet,
    [Parameter(Mandatory, ParameterSetName = 'Inspect')][switch]$InspectUplinks,
    [Parameter(Mandatory, ParameterSetName = 'Run')][switch]$Run,
    [Parameter(Mandatory, ParameterSetName = 'RunInternet')][switch]$RunInternet,
    [Parameter(Mandatory, ParameterSetName = 'Probe')][ValidateSet('198.18.4.2','2001:db8:4::2')][string]$UdpProbe,
    [Parameter(Mandatory, ParameterSetName = 'Run')][Parameter(Mandatory, ParameterSetName = 'Validate')]
    [Parameter(Mandatory, ParameterSetName = 'Inspect')][Parameter(Mandatory, ParameterSetName = 'RunInternet')]
    [Parameter(Mandatory, ParameterSetName = 'ValidateInternet')][ipaddress]$Gateway,
    [Parameter(Mandatory, ParameterSetName = 'Run')][Parameter(Mandatory, ParameterSetName = 'RunInternet')][string]$StopSignal,
    [Parameter(Mandatory, ParameterSetName = 'Run')][Parameter(Mandatory, ParameterSetName = 'RunInternet')]
    [ValidatePattern('^fdbt[a-f0-9]{8}$')][string]$TunnelName,
    [Parameter(Mandatory, ParameterSetName = 'RunInternet')][string]$Heartbeat,
    [Parameter(Mandatory, ParameterSetName = 'Inspect')][Parameter(Mandatory, ParameterSetName = 'RunInternet')][ipaddress]$RelayAddress,
    [Parameter(Mandatory, ParameterSetName = 'Inspect')][Parameter(Mandatory, ParameterSetName = 'RunInternet')][guid]$AdapterA,
    [Parameter(Mandatory, ParameterSetName = 'Inspect')][Parameter(Mandatory, ParameterSetName = 'RunInternet')][guid]$AdapterB,
    [Parameter(Mandatory, ParameterSetName = 'RunInternet')][int]$WslInterface
)

$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'The routed peer requires Windows.' }
. (Join-Path $PSScriptRoot 'relay_routes.ps1')
$destinations = @('198.18.4.2/32', '2001:db8:4::2/128')
$internet = $RunInternet -or $ValidateInternet
if ($internet) { $destinations = @('0.0.0.0/1', '128.0.0.0/1', '::/1', '8000::/1') }
$wireguard = Join-Path $env:ProgramFiles 'WireGuard/wireguard.exe'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$elevated = [Security.Principal.WindowsPrincipal]::new($identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

function Write-Event($Event) { [Console]::WriteLine(($Event | ConvertTo-Json -Depth 5 -Compress)) }

if ($Preflight) {
    Write-Event @{ kind = 'preflight'; elevated = $elevated; wireguardInstalled = [System.IO.File]::Exists($wireguard) }
    return
}

if ($UdpProbe) {
    $address = [ipaddress]$UdpProbe
    $socket = [System.Net.Sockets.UdpClient]::new($address.AddressFamily)
    try {
        $socket.Connect($address, 8444)
        $bytes = [System.Security.Cryptography.RandomNumberGenerator]::GetBytes(1200)
        [void]$socket.Send($bytes, $bytes.Length)
        $response = $socket.ReceiveAsync().WaitAsync([timespan]::FromSeconds(1)).GetAwaiter().GetResult()
        if ([Convert]::ToHexString($response.Buffer) -ne [Convert]::ToHexString($bytes)) { throw 'UDP echo bytes differed.' }
        Write-Event @{ kind = 'udp_echo'; bytes = $response.Buffer.Length }
    } finally { $socket.Dispose() }
    return
}

function Get-Uplinks {
    if ($AdapterA -eq $AdapterB -or $RelayAddress.AddressFamily -ne 'InterNetwork') { throw 'Choose two uplinks and an IPv4 relay.' }
    $available = @(Get-NetAdapter -IncludeHidden)
    $routes = @(Get-NetRoute -PolicyStore ActiveStore -AddressFamily IPv4)
    foreach ($id in $AdapterA,$AdapterB) {
        $adapter = @($available | Where-Object { $_.InterfaceGuid -and [guid]$_.InterfaceGuid -eq $id })
        if ($adapter.Count -ne 1 -or $adapter[0].Status -ne 'Up') { throw "Windows uplink $id is missing or disconnected." }
        $uplink = Get-RelayUplink $adapter[0] $routes
        if (-not $uplink) { throw "Windows uplink $($adapter[0].Name) must have one preferred IPv4 gateway." }
        $uplink
    }
}

function Get-WslInterface {
    $route = @(Find-NetRoute -RemoteIPAddress $Gateway.ToString() |
        Where-Object { $_.DestinationPrefix -and $_.NextHop -eq '0.0.0.0' })
    if ($route.Count -ne 1) { throw 'Windows does not have an on-link route to the WSL gateway.' }
    return $route[0].InterfaceIndex
}

if ($InspectUplinks) {
    $uplinks = @(Get-Uplinks)
    $wslIndex = Get-WslInterface
    if ($wslIndex -in $uplinks.index) { throw 'The WSL link cannot be used as an Internet uplink.' }
    Write-Event @{ uplinks = $uplinks; wslInterface = $wslIndex; elevated = $elevated; wireguardInstalled = [IO.File]::Exists($wireguard) }
    return
}

function Read-LabProfile {
    $contents = [Console]::In.ReadToEnd()
    $lines = @($contents -split '\r?\n' | Where-Object { $_ })
    $private = $Gateway.ToString() -match '^(10\.|172\.(1[6-9]|2[0-9]|3[01])\.|192\.168\.)'
    $endpointPattern = '^Endpoint = ' + [regex]::Escape($Gateway.ToString()) + ':([0-9]{1,5})$'
    $endpoint = [regex]::Match([string]$lines[7], $endpointPattern)
    $port = [int]$endpoint.Groups[1].Value
    if (-not $private -or $lines.Count -ne 8 -or $lines[0] -cne '[Interface]' -or
        $lines[1] -cnotmatch '^PrivateKey = [A-Za-z0-9+/]{43}=$' -or
        $lines[2] -cne 'Address = 198.18.11.2/32, 2001:db8:11::2/128' -or
        $lines[3] -cne 'MTU = 1280' -or $lines[4] -cne '[Peer]' -or
        $lines[5] -cnotmatch '^PublicKey = [A-Za-z0-9+/]{43}=$' -or
        $lines[6] -cne "AllowedIPs = $($destinations -join ', ')" -or $port -lt 1 -or $port -gt 65535) {
        throw 'The WireGuard profile must contain only the two lab routes and the expected private gateway.'
    }
    return ($lines -join "`r`n") + "`r`n"
}

function Read-InternetProfile {
    $lines = @([Console]::In.ReadToEnd() -split '\r?\n' | Where-Object { $_ })
    $private = $Gateway.ToString() -match '^(10\.|172\.(1[6-9]|2[0-9]|3[01])\.|192\.168\.)'
    $endpoint = [regex]::Match([string]$lines[8], '^Endpoint = ' + [regex]::Escape($Gateway.ToString()) + ':([0-9]{1,5})$')
    $port = [int]$endpoint.Groups[1].Value
    $clients = [regex]::Match([string]$lines[2], '^Address = ([0-9.]+)/32, ([a-fA-F0-9:]+)/128$')
    $dns = [regex]::Match([string]$lines[4], '^DNS = ([0-9.]+), ([a-fA-F0-9:]+)$')
    if (-not $private -or $lines.Count -ne 9 -or $lines[0] -cne '[Interface]' -or
        $lines[1] -cnotmatch '^PrivateKey = [A-Za-z0-9+/]{43}=$' -or -not $clients.Success -or
        $lines[3] -cne 'MTU = 1280' -or -not $dns.Success -or $lines[5] -cne '[Peer]' -or
        $lines[6] -cnotmatch '^PublicKey = [A-Za-z0-9+/]{43}=$' -or
        $lines[7] -cne "AllowedIPs = $($destinations -join ', ')" -or $port -lt 1 -or $port -gt 65535) {
        throw 'The Internet profile must contain the two peer addresses, both DNS servers, the four Internet prefixes, and the expected WSL gateway.'
    }
    foreach ($match in $clients,$dns) {
        $v4 = [IPAddress]::Parse($match.Groups[1].Value)
        $v6 = [IPAddress]::Parse($match.Groups[2].Value)
        if ($v4.AddressFamily -ne 'InterNetwork' -or $v6.AddressFamily -ne 'InterNetworkV6') { throw 'Invalid profile address family.' }
    }
    return ($lines -join "`r`n") + "`r`n"
}

if (($Run -or $RunInternet) -and (-not $elevated -or -not [System.IO.File]::Exists($wireguard))) {
    throw 'The native tunnel requires an elevated PowerShell session and WireGuard for Windows.'
}
$labConfigText = if ($internet) { Read-InternetProfile } else { Read-LabProfile }
if ($Validate -or $ValidateInternet) {
    Write-Event @{ kind = 'configuration_valid'; destinations = $destinations }
    return
}

function Get-DefaultRoutes {
    @(Get-NetRoute -PolicyStore ActiveStore | Where-Object DestinationPrefix -In @('0.0.0.0/0','::/0') |
        ForEach-Object { "$($_.DestinationPrefix)|$($_.InterfaceIndex)|$($_.NextHop)|$($_.RouteMetric)" } | Sort-Object)
}

function Invoke-WireGuard([string[]]$Arguments) {
    $info = [System.Diagnostics.ProcessStartInfo]::new($wireguard)
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    foreach ($argument in $Arguments) { $info.ArgumentList.Add($argument) }
    $process = [System.Diagnostics.Process]::Start($info)
    try {
        if (-not $process.WaitForExit(20000)) { $process.Kill(); throw "WireGuard $($Arguments[0]) timed out." }
        if ($process.ExitCode -ne 0) { throw "WireGuard $($Arguments[0]) exited $($process.ExitCode)." }
    } finally { $process.Dispose() }
}

$baseline = @(Get-DefaultRoutes)
$service = 'WireGuardTunnel$' + $TunnelName
if (Get-Service -Name $service -ErrorAction SilentlyContinue) { throw 'The lab tunnel service name is already in use.' }

$security = [System.Security.AccessControl.DirectorySecurity]::new()
$security.SetAccessRuleProtection($true, $false)
$system = [System.Security.Principal.SecurityIdentifier]::new('S-1-5-18')
foreach ($sid in @($identity.User, $system)) {
    $security.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl',
        'ContainerInherit, ObjectInherit', 'None', 'Allow'))
}
$folder = Join-Path $env:ProgramData $TunnelName
if (Test-Path -LiteralPath $folder) { throw 'The lab profile directory already exists.' }
[void][System.IO.FileSystemAclExtensions]::CreateDirectory($security, $folder)
$config = Join-Path $folder "$TunnelName.conf"
$interfaceIndex = $null
$ownedRoutes = @{}
try {
    if ($RunInternet) {
        $uplinks = @(Get-Uplinks)
        if ((Get-WslInterface) -ne $WslInterface -or $WslInterface -in $uplinks.index) { throw 'The WSL route changed during setup.' }
        $prefix = "$RelayAddress/32"
        $routeState = @(Update-SessionRelayRoutes @($AdapterA,$AdapterB) $prefix $WslInterface $ownedRoutes -RequireBoth)
        $lastRouteState = ConvertTo-Json -InputObject $routeState -Compress
        Write-Event @{ kind = 'relay_routes'; uplinks = $routeState }
        $routeClock = [Diagnostics.Stopwatch]::StartNew()
    }
    [System.IO.File]::WriteAllText($config, $labConfigText)
    Invoke-WireGuard @('/installtunnelservice', $config)
    $deadline = [datetime]::UtcNow.AddSeconds(15)
    do {
        $routes = @(Get-NetRoute -PolicyStore ActiveStore -InterfaceAlias $TunnelName -ErrorAction SilentlyContinue)
        $hits = @($routes | Where-Object DestinationPrefix -In $destinations)
        if ($hits.Count -eq $destinations.Count) { break }
        Start-Sleep -Milliseconds 200
    } while ([datetime]::UtcNow -lt $deadline)
    if ($hits.Count -ne $destinations.Count) { throw 'Windows did not install the expected tunnel routes.' }
    $interfaceIndex = $hits[0].InterfaceIndex
    $probes = if ($RunInternet) { @('1.0.0.1','208.67.222.222','2606:4700:4700::1001','9000::1') } else {
        @($destinations | ForEach-Object { ($_ -split '/')[0] })
    }
    for ($index = 0; $index -lt $probes.Count; $index++) {
        $selected = @(Find-NetRoute -RemoteIPAddress $probes[$index] |
            Where-Object { $_.DestinationPrefix -eq $destinations[$index] -and $_.InterfaceIndex -eq $interfaceIndex })
        if ($selected.Count -ne 1) { throw "Windows did not select the tunnel for $($probes[$index])." }
    }
    if ($RunInternet) {
        if ((Get-WslInterface) -ne $WslInterface) { throw 'The WireGuard endpoint route was captured.' }
        $dnsLine = ($labConfigText -split '\r?\n' | Where-Object { $_ -like 'DNS = *' })
        foreach ($server in ($dnsLine.Substring(6) -split ', ')) {
            $dnsRoute = @(Find-NetRoute -RemoteIPAddress $server |
                Where-Object { $_.DestinationPrefix -and $_.InterfaceIndex -eq $interfaceIndex })
            if ($dnsRoute.Count -ne 1) { throw "The configured DNS server $server is not routed through the tunnel." }
        }
    }
    if (($baseline -join "`n") -cne ((Get-DefaultRoutes) -join "`n")) { throw 'A Windows default route changed during activation.' }
    Write-Event @{ kind = 'ready'; name = $TunnelName; index = $interfaceIndex; destinations = $destinations; defaultRoutesMatched = $true }
    $deadline = [datetime]::UtcNow.AddMinutes(10)
    $controlDirectory = [System.IO.Path]::GetDirectoryName($StopSignal)
    while ([System.IO.Directory]::Exists($controlDirectory) -and -not [System.IO.File]::Exists($StopSignal)) {
        if ($RunInternet) {
            $lease = Get-Item -LiteralPath $Heartbeat -ErrorAction SilentlyContinue
            if (-not $lease -or ([datetime]::UtcNow - $lease.LastWriteTimeUtc).TotalSeconds -gt 20) {
                throw 'The WSL gateway stopped renewing the routing session.'
            }
            if ((Get-Service -Name $service -ErrorAction SilentlyContinue).Status -ne 'Running') {
                throw 'The Windows WireGuard tunnel service stopped during the session.'
            }
            if ($routeClock.Elapsed.TotalSeconds -ge 2) {
                if ((Get-WslInterface) -ne $WslInterface) { throw 'The private route to WSL changed during the session.' }
                $routeState = @(Update-SessionRelayRoutes @($AdapterA,$AdapterB) $prefix $WslInterface $ownedRoutes)
                $current = ConvertTo-Json -InputObject $routeState -Compress
                if ($current -cne $lastRouteState) {
                    Write-Event @{ kind = 'relay_routes'; uplinks = $routeState }
                    $lastRouteState = $current
                }
                $routeClock.Restart()
            }
        } elseif ([datetime]::UtcNow -gt $deadline) { throw 'The local routed test expired.' }
        Start-Sleep -Milliseconds 200
    }
} finally {
    try {
        if (Get-Service -Name $service -ErrorAction SilentlyContinue) { Invoke-WireGuard @('/uninstalltunnelservice', $TunnelName) }
        $deadline = [datetime]::UtcNow.AddSeconds(20)
        do {
            $pendingService = Get-Service -Name $service -ErrorAction SilentlyContinue
            $pendingRoutes = @(Get-NetRoute -PolicyStore ActiveStore | Where-Object InterfaceAlias -eq $TunnelName)
            if (-not $pendingService -and $pendingRoutes.Count -eq 0) { break }
            Start-Sleep -Milliseconds 250
        } while ([datetime]::UtcNow -lt $deadline)
        if ($pendingService) { throw 'The tunnel service was not removed.' }
        if (Test-Path -LiteralPath $config) { Remove-Item -LiteralPath $config }
        Remove-Item -LiteralPath $folder
        if ($pendingRoutes.Count) { throw 'The tunnel interface still has active Windows routes.' }
    } finally {
        if ($ownedRoutes.Count) {
            $adapters = @(Get-NetAdapter -IncludeHidden)
            $errors = @(foreach ($owned in $ownedRoutes.Values) {
                try { Remove-SessionRelayRoute $owned $adapters } catch { $_.Exception.Message }
            })
            if ($errors.Count) { throw ($errors -join ' ') }
        }
    }
    $defaultRoutesMatched = ($baseline -join "`n") -ceq ((Get-DefaultRoutes) -join "`n")
    if (-not $defaultRoutesMatched -and -not $RunInternet) { throw 'The Windows default routes differ from the starting state.' }
    Write-Event @{ kind = 'cleaned'; defaultRoutesMatched = $defaultRoutesMatched }
}
