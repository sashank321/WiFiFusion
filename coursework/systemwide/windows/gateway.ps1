#Requires -Version 7.4
[CmdletBinding()]
param(
    [string]$Configuration,
    [string]$LogDirectory,
    [string]$Distribution = 'Ubuntu',
    [switch]$Connect
)

$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'Run this launcher from Windows PowerShell 7.' }
if ($Connect -and -not $Configuration) { throw 'Starting the gateway requires a relay configuration.' }
if ($Connect) {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    if (-not ([Security.Principal.WindowsPrincipal]::new($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw 'Starting Internet routing requires an elevated Windows PowerShell 7 session.'
    }
}

$workspace = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
$pwshPath = (Get-Process -Id $PID).Path
if (-not $pwshPath -or [IO.Path]::GetFileName($pwshPath) -ne 'pwsh.exe') { throw 'Could not locate the current PowerShell 7 executable.' }
$wsl = Join-Path $env:WINDIR 'System32/wsl.exe'
$toolArguments = @('--glorytun', 'work/systemwide-tools/glorytun-0.3.1', '--wg', 'work/systemwide-tools/wireguard/usr/bin/wg')
$bridge = @{ FDBT_WINDOWS_PWSH = $pwshPath; FDBT_GATEWAY_CONFIG = $null; FDBT_GATEWAY_LOG_DIR = $null }
if ($Configuration) {
    $bridge.FDBT_GATEWAY_CONFIG = (Resolve-Path -LiteralPath $Configuration).Path
    $bridge.FDBT_GATEWAY_LOG_DIR = if ($LogDirectory) {
        $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($LogDirectory)
    } else { Join-Path $workspace 'work/gateway-logs' }
}

# Share only these process-local paths with WSL. Path translation preserves spaces and drive letters.
$previous = @{}
foreach ($key in @($bridge.Keys) + 'WSLENV') { $previous[$key] = [Environment]::GetEnvironmentVariable($key, 'Process') }
$existing = @($env:WSLENV -split ':' | Where-Object { $_ -and ($_ -split '/', 2)[0] -notin $bridge.Keys })
$added = @($bridge.Keys | Where-Object { $bridge[$_] } | ForEach-Object { "$_/pu" })

Push-Location -LiteralPath $workspace
try {
    foreach ($key in $bridge.Keys) { [Environment]::SetEnvironmentVariable($key, ($bridge[$key] ?? [NullString]::Value), 'Process') }
    [Environment]::SetEnvironmentVariable('WSLENV', (($existing + $added) -join ':'), 'Process')
    if ($Configuration) {
        $options = if ($Connect) { @('--enable-windows-routing') } else { @() }
        & $wsl --distribution $Distribution --user root --exec unshare --mount --propagation private -- `
            python3 -B -m systemwide.gateway.windows_gateway @toolArguments @options
    } else {
        & $wsl --distribution $Distribution --exec python3 -B -m systemwide.gateway.windows_gateway `
            @toolArguments --check-installation
    }
    $result = $LASTEXITCODE
} finally {
    foreach ($key in $previous.Keys) { [Environment]::SetEnvironmentVariable($key, ($previous[$key] ?? [NullString]::Value), 'Process') }
    Pop-Location
}
exit $result
