<#
.SYNOPSIS
Commit real project changes and push WiFiAnalyzer/main from this checkout.
.PARAMETER Preview
Show the eligible changes without staging, committing, fetching, or pushing.
#>
[CmdletBinding()]
param([switch]$Preview)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$gitExe = 'C:/Program Files/Git/cmd/git.exe'
$ghExe = 'C:/Program Files/GitHub CLI/gh.exe'
$logFile = $null
$runLock = $null

function Write-SyncLog([string]$Message) {
    $line = '{0} {1}' -f ([DateTimeOffset]::Now.ToString('o')), $Message
    Write-Output $line
    if (-not $Preview -and $null -ne $logFile) {
        Add-Content -LiteralPath $logFile -Value $line -Encoding UTF8
    }
}

function Invoke-RepoGit {
    param([string[]]$GitArgs)
    # Windows PowerShell represents native stderr as error records. Check the
    # process exit code explicitly instead of treating ordinary Git notices as failures.
    $ErrorActionPreference = 'Continue'
    $outputLines = @(& $gitExe -c core.quotepath=false -c core.autocrlf=false -C $repoRoot @GitArgs 2>&1 |
        ForEach-Object { $_.ToString() })
    $resultCode = $LASTEXITCODE
    if ($resultCode -ne 0) {
        throw ('Git {0} failed (exit {1}): {2}' -f $GitArgs[0], $resultCode, ($outputLines -join ' '))
    }
    return $outputLines
}

function Test-ProjectPath([string]$Path) {
    # Only the project's source/documentation locations are auto-staged.
    if ($Path -match '(^|/)(\.env($|\.)|id_rsa($|\.)|id_ed25519($|\.)|credentials($|\.)|secrets?($|\.))|\.(pem|p12|pfx|key)$') {
        return $false
    }
    return (
        $Path -match '^(docs|scripts|src|tests|notebooks|packet_tracer|reports)/' -or
        $Path -match '^data/templates/' -or
        $Path -match '^data/(raw|processed)/\.gitkeep$' -or
        $Path -match '^[^/]+\.(py|md)$' -or
        $Path -match '^requirements([-_.][^/]*)?\.txt$' -or
        $Path -in @('pyproject.toml', 'uv.lock', '.gitignore', '.gitattributes', '.editorconfig')
    )
}

try {
    if (-not (Test-Path -LiteralPath $gitExe)) { throw 'Git executable is unavailable.' }
    $gitDir = (Invoke-RepoGit -GitArgs @('rev-parse', '--absolute-git-dir')) -join ''
    $logFile = Join-Path $gitDir 'daily-git-sync.log'
    if (-not $Preview) {
        $runLock = [System.IO.File]::Open(
            (Join-Path $gitDir 'daily-git-sync.lock'),
            [System.IO.FileMode]::OpenOrCreate,
            [System.IO.FileAccess]::ReadWrite,
            [System.IO.FileShare]::None)
    }

    $remote = (Invoke-RepoGit -GitArgs @('remote', 'get-url', 'origin')) -join ''
    if ($remote -ne 'https://github.com/sashank321/WiFiAnalyzer.git') {
        throw 'Origin differs from the authorized WiFiAnalyzer repository.'
    }
    $branch = (Invoke-RepoGit -GitArgs @('branch', '--show-current')) -join ''
    if ($branch -ne 'main') { throw 'Checkout is not on main; automatic sync skipped.' }
    foreach ($statePath in @('MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'index.lock')) {
        if (Test-Path -LiteralPath (Join-Path $gitDir $statePath)) {
            throw ('Git operation in progress ({0}); automatic sync skipped.' -f $statePath)
        }
    }
    if (@(Invoke-RepoGit -GitArgs @('ls-files', '--unmerged')).Count -gt 0) {
        throw 'Unresolved conflicts; automatic sync skipped.'
    }

    $changed = @(
        Invoke-RepoGit -GitArgs @('diff', '--name-only', '--no-renames', 'HEAD', '--')
        Invoke-RepoGit -GitArgs @('ls-files', '--others', '--exclude-standard')
    ) | Where-Object { $_ } | Sort-Object -Unique
    $eligible = @($changed | Where-Object { Test-ProjectPath $_ })
    $excluded = @($changed | Where-Object { -not (Test-ProjectPath $_) })
    $staged = @(Invoke-RepoGit -GitArgs @('diff', '--cached', '--name-only', '--no-renames'))
    if (@($staged | Where-Object { -not (Test-ProjectPath $_) }).Count -gt 0) {
        throw 'The index contains files outside the automatic commit scope; review it manually.'
    }

    Write-SyncLog ('Eligible changed files: {0}; files left untouched: {1}.' -f $eligible.Count, $excluded.Count)
    if ($Preview) {
        $eligible | ForEach-Object { Write-Output ('  INCLUDE {0}' -f $_) }
        $excluded | ForEach-Object { Write-Output ('  SKIP {0}' -f $_) }
        Write-Output 'Preview only. No files, index, commits, or remote refs changed.'
        exit 0
    }

    if (-not (Test-Path -LiteralPath $ghExe)) { throw 'GitHub CLI is unavailable.' }
    $env:GIT_TERMINAL_PROMPT = '0'
    $env:GCM_INTERACTIVE = 'Never'
    # Use the existing GitHub CLI login without persisting a token or changing
    # global Git configuration. These helper options apply only to this process.
    $authArgs = @('-c', 'credential.helper=', '-c', ('credential.helper=!"{0}" auth git-credential' -f $ghExe))
    Invoke-RepoGit -GitArgs ($authArgs + @('fetch', '--no-tags', 'origin', 'main')) |
        ForEach-Object { Write-SyncLog $_ }
    $counts = ((Invoke-RepoGit -GitArgs @('rev-list', '--left-right', '--count', 'origin/main...HEAD')) -join '').Trim() -split '\s+'
    if ([int]$counts[0] -gt 0) {
        throw 'Origin/main has changes absent locally. Reconcile them manually before automatic sync.'
    }

    if ($eligible.Count -gt 0) {
        Invoke-RepoGit -GitArgs (@('add', '--') + $eligible) | ForEach-Object { Write-SyncLog $_ }
    }
    $staged = @(Invoke-RepoGit -GitArgs @('diff', '--cached', '--name-only'))
    if ($staged.Count -gt 0) {
        Invoke-RepoGit -GitArgs @('diff', '--cached', '--check') | ForEach-Object { Write-SyncLog $_ }
        $indiaNow = [TimeZoneInfo]::ConvertTimeBySystemTimeZoneId([DateTimeOffset]::Now, 'India Standard Time')
        $message = 'chore: save WiFiAnalyzer progress ({0} IST)' -f $indiaNow.ToString('yyyy-MM-dd')
        Invoke-RepoGit -GitArgs @('commit', '-m', $message) | ForEach-Object { Write-SyncLog $_ }
    }
    $ahead = [int]((Invoke-RepoGit -GitArgs @('rev-list', '--count', 'origin/main..HEAD')) -join '')
    if ($ahead -gt 0) {
        Invoke-RepoGit -GitArgs ($authArgs + @('push', '--porcelain', 'origin', 'main')) |
            ForEach-Object { Write-SyncLog $_ }
        Write-SyncLog ('Pushed {0} pending commit(s).' -f $ahead)
    }
    else {
        Write-SyncLog 'No new changes or pending commits; nothing to push.'
    }
}
catch {
    Write-SyncLog ('ERROR: {0}' -f $_.Exception.Message)
    exit 1
}
finally {
    if ($null -ne $runLock) { $runLock.Dispose() }
}
