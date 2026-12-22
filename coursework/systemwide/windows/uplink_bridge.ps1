#Requires -Version 7.4
[CmdletBinding(DefaultParameterSetName = 'Run')]
param(
    [Parameter(Mandatory, ParameterSetName = 'Run')][string]$Configuration,
    [Parameter(ParameterSetName = 'Run')][string]$CancelSignal,
    [Parameter(Mandatory, ParameterSetName = 'List')][switch]$ListAdapters,
    [Parameter(ParameterSetName = 'List')][switch]$AsJson
)

$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'The uplink bridge requires Windows Winsock.' }

if ($ListAdapters) {
    $adapters = @(foreach ($adapter in [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
        if (-not $adapter.Supports([System.Net.NetworkInformation.NetworkInterfaceComponent]::IPv4)) { continue }
        $properties = $adapter.GetIPProperties()
        [pscustomobject]@{
            Name = $adapter.Name
            AdapterId = $adapter.Id
            Index = $properties.GetIPv4Properties().Index
            Status = $adapter.OperationalStatus.ToString()
            Type = $adapter.NetworkInterfaceType.ToString()
            IPv4 = @($properties.UnicastAddresses | Where-Object { $_.Address.AddressFamily -eq 'InterNetwork' } |
                ForEach-Object { $_.Address.ToString() })
        }
    })
    if ($AsJson) { ConvertTo-Json -InputObject $adapters -Depth 4 -Compress } else { $adapters }
    return
}

if (-not ('Fdbt.Systemwide.UplinkBridge' -as [type])) {
    Add-Type -Path (Join-Path $PSScriptRoot 'UplinkBridge.cs')
}
$configPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Configuration)
if ($CancelSignal) {
    $CancelSignal = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($CancelSignal)
}
$stop = [System.Threading.CancellationTokenSource]::new()
$task = [Fdbt.Systemwide.UplinkBridge]::RunAsync($configPath, $stop.Token)
try {
    while (-not $task.IsCompleted) {
        if ($CancelSignal -and [System.IO.File]::Exists($CancelSignal)) { $stop.Cancel(); break }
        Start-Sleep -Milliseconds 100
    }
    [void]$task.GetAwaiter().GetResult()
} finally {
    $stop.Cancel()
    $stop.Dispose()
}
