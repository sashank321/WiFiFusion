function Get-RelayUplink($Adapter, $Routes) {
    if (-not $Adapter -or $Adapter.Status -ne 'Up') { return }
    $defaults = @($Routes | Where-Object { $_.DestinationPrefix -eq '0.0.0.0/0' -and
        $_.InterfaceIndex -eq $Adapter.ifIndex -and $_.NextHop -ne '0.0.0.0' } | Sort-Object RouteMetric)
    if (-not $defaults.Count) { return }
    $metric = $defaults[0].RouteMetric
    $hops = @($defaults | Where-Object RouteMetric -eq $metric | ForEach-Object NextHop | Sort-Object -Unique)
    if ($hops.Count -ne 1) { return }
    [pscustomobject]@{ name = $Adapter.Name; index = $Adapter.ifIndex; nextHop = $hops[0]; id = [guid]$Adapter.InterfaceGuid }
}

function Find-SessionRelayRoute($Pin, $Routes) {
    $Routes | Where-Object { $_.DestinationPrefix -eq $Pin.DestinationPrefix -and
        $_.InterfaceIndex -eq $Pin.InterfaceIndex -and $_.NextHop -eq $Pin.NextHop -and $_.RouteMetric -eq $Pin.RouteMetric }
}

function Remove-SessionRelayRoute($Pin, $Adapters) {
    $matching = @(Find-SessionRelayRoute $Pin (Get-NetRoute -PolicyStore ActiveStore -AddressFamily IPv4))
    if (-not $matching.Count) { return }
    $owner = @($Adapters | Where-Object ifIndex -eq $Pin.InterfaceIndex)
    if ($owner.Count -ne 1 -or -not $owner[0].InterfaceGuid) {
        throw 'Windows still reports the old relay route but its adapter identity is unavailable.'
    }
    if ([guid]$owner[0].InterfaceGuid -ne $Pin.AdapterId) {
        # Windows may recycle an interface index after the original adapter is removed.
        return
    }
    foreach ($route in $matching) { Remove-NetRoute -InputObject $route -Confirm:$false }
    if (Find-SessionRelayRoute $Pin (Get-NetRoute -PolicyStore ActiveStore -AddressFamily IPv4)) {
        throw 'A session route to the relay still exists.'
    }
}

function Update-SessionRelayRoutes($Ids, $Prefix, $WslIndex, $Owned, [switch]$RequireBoth) {
    $adapters = @(Get-NetAdapter -IncludeHidden)
    foreach ($id in $Ids) {
        $adapter = $adapters | Where-Object { $_.InterfaceGuid -and [guid]$_.InterfaceGuid -eq $id } | Select-Object -First 1
        $routes = @(Get-NetRoute -PolicyStore ActiveStore -AddressFamily IPv4)
        $uplink = Get-RelayUplink $adapter $routes
        if ($uplink -and $uplink.index -eq $WslIndex) { throw 'The WSL link cannot be used as an Internet uplink.' }
        try {
            $old = $Owned[$id]
            if ($old -and (-not $uplink -or $old.InterfaceIndex -ne $uplink.index -or $old.NextHop -ne $uplink.nextHop)) {
                Remove-SessionRelayRoute $old $adapters
                $Owned.Remove($id)
                $routes = @(Get-NetRoute -PolicyStore ActiveStore -AddressFamily IPv4)
            }
            if (-not $uplink) { throw 'The adapter is down or has no unambiguous IPv4 gateway.' }
            $existing = @($routes | Where-Object { $_.DestinationPrefix -eq $Prefix -and $_.InterfaceIndex -eq $uplink.index })
            if (-not $existing.Count) {
                $null = New-NetRoute -DestinationPrefix $Prefix -InterfaceIndex $uplink.index -NextHop $uplink.nextHop `
                    -RouteMetric 1 -PolicyStore ActiveStore
                $Owned[$id] = [pscustomobject]@{ AdapterId = $id; DestinationPrefix = $Prefix; InterfaceIndex = $uplink.index;
                                                NextHop = $uplink.nextHop; RouteMetric = 1 }
            } elseif ($existing.Count -ne 1 -or $existing[0].NextHop -ne $uplink.nextHop) {
                throw 'An existing route to the relay conflicts with the current gateway.'
            } elseif ($Owned[$id] -and -not (Find-SessionRelayRoute $Owned[$id] $existing)) {
                # An outside change replaced our route. Leave the replacement in place.
                $Owned.Remove($id)
            }
            [pscustomobject]@{ adapter = $id; index = $uplink.index; nextHop = $uplink.nextHop; state = 'ready' }
        } catch {
            if ($RequireBoth) { throw }
            [pscustomobject]@{ adapter = $id; state = 'unavailable'; reason = $_.Exception.Message }
        }
    }
}
