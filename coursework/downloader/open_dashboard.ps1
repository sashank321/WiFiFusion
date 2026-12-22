#Requires -Version 7.4
[CmdletBinding()]
param([ValidateRange(1, 65535)][int]$Port = 4173)

$ErrorActionPreference = 'Stop'
$node = Get-Command node -CommandType Application | Select-Object -First 1
if (-not $node) { throw 'Install Node.js 20 or later.' }
$previousShell = $env:FDBT_PWSH
try {
    $env:FDBT_PWSH = Join-Path $PSHOME 'pwsh.exe'
    & $node.Source (Join-Path $PSScriptRoot 'dashboard.mjs') $Port
    if ($LASTEXITCODE -ne 0) { throw "Dashboard process exited with code $LASTEXITCODE." }
} finally {
    $env:FDBT_PWSH = $previousShell
}
