#Requires -Version 7.4
$ErrorActionPreference = 'Stop'
$node = (Get-Command node -CommandType Application | Select-Object -First 1).Source
$entry = (Resolve-Path -LiteralPath './downloader/dashboard.mjs').Path
$port = 4173
$listener = Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort $port -State Listen -ErrorAction SilentlyContinue
if ($listener) {
    $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$($listener.OwningProcess)"
    $isFdbt = $owner.Name -eq 'node.exe' -and $owner.CommandLine.Contains($entry, [StringComparison]::OrdinalIgnoreCase)
    if ($isFdbt) {
        $previous = Invoke-RestMethod -Uri "http://127.0.0.1:$port/api/session" -TimeoutSec 3
        if ($previous.latest) {
            $run = Invoke-RestMethod -Uri "http://127.0.0.1:$port/api/run/$($previous.latest.id)" -TimeoutSec 3
            if ($run.state -in 'starting', 'running', 'cancelling') { $isFdbt = $false }
        }
    }
    if ($isFdbt) {
        $existing = Get-Process -Id $listener.OwningProcess
        Stop-Process -InputObject $existing
        if (-not $existing.WaitForExit(3000)) { throw 'The previous dashboard is still exiting.' }
    } else { $port = 0 }
}

$logs = New-Item -ItemType Directory -Path (Join-Path (Get-Location) ('work/runs/fdbt/fdbt-dashboard-server-' + [Guid]::NewGuid().ToString('N').Substring(0,8)))
$env:FDBT_PWSH = Join-Path $PSHOME 'pwsh.exe'
$dashboard = Start-Process -FilePath $node -ArgumentList @(('"' + $entry + '"'),([string]$port)) -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $logs.FullName 'stdout.log') -RedirectStandardError (Join-Path $logs.FullName 'stderr.log') -PassThru
$limit = [DateTime]::UtcNow.AddSeconds(8)
do {
    $line = Get-Content -LiteralPath (Join-Path $logs.FullName 'stdout.log') -TotalCount 1 -ErrorAction SilentlyContinue
    if ($line -or $dashboard.HasExited) { break }
    Start-Sleep -Milliseconds 100
} while ([DateTime]::UtcNow -lt $limit)
if (-not $line -or $line -notmatch '(http://127\.0\.0\.1:\d+)$') {
    Get-Content -LiteralPath (Join-Path $logs.FullName 'stderr.log')
    throw 'Dashboard did not start.'
}
$address = $Matches[1]
$line
'Dashboard process ID: ' + $dashboard.Id
& $node ./downloader/tests/dashboard-smoke.mjs (Join-Path $PSHOME 'pwsh.exe') $address
exit $LASTEXITCODE
