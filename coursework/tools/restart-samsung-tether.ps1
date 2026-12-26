param([switch]$RestartDevice)

$ErrorActionPreference = 'Stop'
$adapter = Get-NetAdapter -Name Ethernet
if ($adapter.InterfaceDescription -notmatch 'SAMSUNG.*(Remote NDIS|RNDIS)') {
    throw 'Ethernet no longer refers to the Samsung USB tether.'
}
if ($RestartDevice) {
    $devices = @(Get-PnpDevice -Class Net -PresentOnly | Where-Object FriendlyName -eq $adapter.InterfaceDescription)
    if ($devices.Count -ne 1 -or $devices[0].Problem -ne 10) {
        throw 'There is no unique, present Samsung adapter with problem code 10.'
    }
    $null = & (Join-Path $env:WINDIR 'System32/pnputil.exe') /restart-device $devices[0].InstanceId
    exit $LASTEXITCODE
}
Restart-NetAdapter -Name $adapter.Name -Confirm:$false
