<#
.SYNOPSIS
Read-only Windows prerequisite check for WiFiAnalyzer.
.DESCRIPTION
Does not install software, enumerate networks, or start throughput tests.
WSL distribution health and iperf3 inside WSL must be checked separately.
Exit 0 means Windows tools were found, not that the experiment is ready.
#>
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$missingRequired = 0

Write-Output 'WiFiAnalyzer: Windows prerequisite check'
Write-Output ''

foreach ($tool in @('git', 'netsh.exe', 'wsl.exe')) {
    $command = Get-Command $tool -ErrorAction SilentlyContinue
    if ($null -ne $command) {
        Write-Output ("[FOUND] {0}: {1}" -f $tool, $command.Source)
    }
    else {
        Write-Output ("[MISSING] {0}" -f $tool)
        $missingRequired++
    }
}

$pythonCandidates = @(
    (Join-Path $projectRoot '.venv-win/Scripts/python.exe'),
    'py',
    'python',
    'python3'
)
$pythonFound = $false
foreach ($candidate in $pythonCandidates) {
    $command = Get-Command $candidate -ErrorAction SilentlyContinue
    if ($null -eq $command) { continue }
    try {
        $versionOutput = & $command.Source --version 2>&1
        $versionExit = $LASTEXITCODE
        $versionText = $versionOutput -join ' '
        if ($versionExit -eq 0 -and $versionText -match 'Python (\d+)\.(\d+)') {
            $major = [int]$Matches[1]
            $minor = [int]$Matches[2]
            if ($major -eq 3 -and $minor -ge 10) {
                Write-Output ("[FOUND] {0}: {1}" -f $command.Source, $versionText)
                $pythonFound = $true
                break
            }
        }
    }
    catch {
        # Continue past missing interpreters and inaccessible Store aliases.
    }
}
if (-not $pythonFound) {
    Write-Output '[INFO] No working Windows Python 3.10+ found. WSL Python is checked separately.'
}

$iperf = Get-Command iperf3 -ErrorAction SilentlyContinue
if ($null -ne $iperf) {
    Write-Output ("[FOUND] Windows iperf3: {0}" -f $iperf.Source)
}
else {
    Write-Output '[INFO] No Windows iperf3 found. The planned client uses iperf3 inside WSL.'
}

Write-Output ''
Write-Output 'Next: follow docs/SETUP.md to verify WSL Python, Wi-Fi output, and the wired server.'
Write-Output 'Analysis packages and Packet Tracer have not been checked.'
if ($missingRequired -gt 0) {
    Write-Output '[ACTION] Required Windows tools are missing; see the setup guide.'
    exit 1
}
Write-Output '[OK] Windows command prerequisites found. Experiment readiness is not yet verified.'
exit 0
