<#
.SYNOPSIS
Register the daily 21:00 Asia/Kolkata Windows task for this checkout.
.PARAMETER Preview
Show the task configuration without registering it.
#>
[CmdletBinding()]
param([switch]$Preview)

$ErrorActionPreference = 'Stop'
$taskName = 'WiFiAnalyzer-Daily-Git-Sync'
$repoRoot = Split-Path -Parent $PSScriptRoot
$syncScript = Join-Path $PSScriptRoot 'daily_git_sync.ps1'
$shellExe = Join-Path $env:SystemRoot 'System32/WindowsPowerShell/v1.0/powershell.exe'
$indiaNow = [TimeZoneInfo]::ConvertTimeBySystemTimeZoneId([DateTimeOffset]::Now, 'India Standard Time')
$firstRun = [DateTimeOffset]::new($indiaNow.Year, $indiaNow.Month, $indiaNow.Day, 21, 0, 0, [TimeSpan]::FromMinutes(330))
if ($firstRun -le $indiaNow) { $firstRun = $firstRun.AddDays(1) }
$userId = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$arguments = '-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}"' -f $syncScript

if ($Preview) {
    [pscustomobject]@{
        TaskName = $taskName
        FirstRun = $firstRun.ToString('o')
        Repeat = 'Daily, 21:00 Asia/Kolkata; no end date'
        User = $userId
        Command = $shellExe
        Arguments = $arguments
        WorkingDirectory = $repoRoot
        CatchUpMissedRuns = $true
        Logon = 'Interactive user; no stored password'
    } | Format-List
    exit 0
}

if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
    throw ('Task {0} already exists; inspect it before changing its configuration.' -f $taskName)
}
$action = New-ScheduledTaskAction -Execute $shellExe -Argument $arguments -WorkingDirectory $repoRoot
$trigger = New-ScheduledTaskTrigger -Daily -At $firstRun.LocalDateTime
$trigger.StartBoundary = $firstRun.ToString('yyyy-MM-ddTHH:mm:sszzz')
$principal = New-ScheduledTaskPrincipal -UserId $userId -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RunOnlyIfNetworkAvailable `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger `
    -Principal $principal -Settings $settings `
    -Description 'Daily 21:00 IST: commit real WiFiAnalyzer project changes and push main; no empty commits or forced updates.' |
    Select-Object TaskName, State
Get-ScheduledTaskInfo -TaskName $taskName | Select-Object NextRunTime, LastRunTime, LastTaskResult
