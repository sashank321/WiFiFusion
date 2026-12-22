#Requires -Version 7.4
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../relay_routes.ps1')

function Assert-That($Condition, $Message) {
    if (-not $Condition) { throw $Message }
}

function Route($Prefix, $Index, $Hop, $Metric) {
    [pscustomobject]@{ DestinationPrefix = $Prefix; InterfaceIndex = $Index; NextHop = $Hop; RouteMetric = $Metric }
}

function Get-NetAdapter([switch]$IncludeHidden) { $script:adapters }
function Get-NetRoute($PolicyStore, $AddressFamily) {
    Assert-That ($PolicyStore -eq 'ActiveStore' -and $AddressFamily -eq 'IPv4') 'Read the wrong routing table.'
    $script:routes.ToArray()
}
function New-NetRoute($DestinationPrefix, $InterfaceIndex, $NextHop, $RouteMetric, $PolicyStore) {
    Assert-That ($PolicyStore -eq 'ActiveStore' -and $DestinationPrefix -eq $prefix) 'Attempted to write outside the relay route.'
    $script:routes.Add((Route $DestinationPrefix $InterfaceIndex $NextHop $RouteMetric))
}
function Remove-NetRoute($InputObject, [switch]$Confirm) {
    Assert-That ($InputObject.DestinationPrefix -eq $prefix) 'Attempted to remove a default or unrelated route.'
    Assert-That ($script:routes.Remove($InputObject)) 'Did not remove the owned route.'
}

$a = [guid]::NewGuid()
$b = [guid]::NewGuid()
$prefix = '192.0.2.9/32'
$adapters = @([pscustomobject]@{ InterfaceGuid = $a; ifIndex = 10; Status = 'Up'; Name = 'Wi-Fi' },
              [pscustomobject]@{ InterfaceGuid = $b; ifIndex = 20; Status = 'Up'; Name = 'Phone' })
$routes = [System.Collections.Generic.List[object]]::new()
$defaultA = Route '0.0.0.0/0' 10 '192.168.0.1' 10
$defaultB = Route '0.0.0.0/0' 20 '192.168.20.1' 10
$borrowed = Route $prefix 10 $defaultA.NextHop 5
foreach ($route in $defaultA,$defaultB,$borrowed) { $routes.Add($route) }
$owned = @{}

$state = @(Update-SessionRelayRoutes @($a,$b) $prefix 49 $owned -RequireBoth)
Assert-That ($state.Count -eq 2 -and $owned.Count -eq 1 -and $owned.ContainsKey($b)) 'Startup did not preserve the user-owned route.'

$defaultB.NextHop = '192.168.21.1'
$state = @(Update-SessionRelayRoutes @($a,$b) $prefix 49 $owned)
Assert-That ($owned[$b].NextHop -eq '192.168.21.1' -and $state[1].state -eq 'ready') 'A DHCP gateway change did not refresh the pin.'
Assert-That (@($routes | Where-Object { $_.DestinationPrefix -eq $prefix -and $_.NextHop -eq '192.168.20.1' }).Count -eq 0) 'A stale gateway route remained.'

$adapters[1].Status = 'Disconnected'
$state = @(Update-SessionRelayRoutes @($a,$b) $prefix 49 $owned)
Assert-That ($state[0].state -eq 'ready' -and $state[1].state -eq 'unavailable' -and -not $owned.ContainsKey($b)) 'Phone disconnect disrupted the remaining link.'

$adapters[1].Status = 'Up'
$adapters[1].ifIndex = 21
$defaultB.InterfaceIndex = 21
$state = @(Update-SessionRelayRoutes @($a,$b) $prefix 49 $owned)
Assert-That ($state[1].state -eq 'ready' -and $owned[$b].InterfaceIndex -eq 21) 'A returning phone was not rebound.'

$external = Route $prefix 21 '192.168.21.99' 4
$routes.Add($external)
$state = @(Update-SessionRelayRoutes @($a,$b) $prefix 49 $owned)
Assert-That ($state[1].state -eq 'unavailable' -and $routes.Contains($external)) 'A conflicting external route was changed or accepted.'

$snapshot = $adapters
$adapters = @($snapshot[0])
$state = @(Update-SessionRelayRoutes @($a,$b) $prefix 49 $owned)
Assert-That ($state[0].state -eq 'ready' -and $state[1].state -eq 'unavailable' -and $owned.ContainsKey($b)) 'An incomplete adapter snapshot lost route ownership.'
$adapters = $snapshot

# Simulate Windows reusing the old index for an unrelated interface.
$recycled = $routes | Where-Object { $_.DestinationPrefix -eq $prefix -and $_.InterfaceIndex -eq 21 -and $_.RouteMetric -eq 1 }
$adapters += [pscustomobject]@{ InterfaceGuid = [guid]::NewGuid(); ifIndex = 21; Status = 'Up'; Name = 'Other adapter' }
$adapters[1].ifIndex = 22
$defaultB.InterfaceIndex = 22
$state = @(Update-SessionRelayRoutes @($a,$b) $prefix 49 $owned)
Assert-That ($state[1].state -eq 'ready' -and $owned[$b].InterfaceIndex -eq 22 -and $routes.Contains($recycled)) 'Reusing a prior interface index interfered with recovery or an unrelated route.'

Remove-SessionRelayRoute $owned[$b] $adapters
Assert-That ($routes.Count -eq 5 -and $routes.Contains($defaultA) -and $routes.Contains($defaultB) -and
    $routes.Contains($borrowed) -and $routes.Contains($external) -and $routes.Contains($recycled)) 'Cleanup touched a route outside session ownership.'

$adapters[1].Status = 'Disconnected'
$failed = $false
try { $null = Update-SessionRelayRoutes @($a,$b) $prefix 49 @{} -RequireBoth } catch { $failed = $true }
Assert-That $failed 'Initial activation accepted one disconnected uplink.'
'Passed relay-route admission, DHCP change, disconnect, interface renumbering, conflicting routes, and cleanup.'
