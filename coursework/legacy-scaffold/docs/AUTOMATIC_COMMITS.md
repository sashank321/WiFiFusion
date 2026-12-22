# Daily automatic commits and push

The Windows task `WiFiAnalyzer-Daily-Git-Sync` is configured by `scripts/register_daily_sync.ps1` for 9:00 PM IST (Asia/Kolkata) daily, with no end date. It runs `scripts/daily_git_sync.ps1` from this checkout. Registration must succeed before the schedule is active.

The job commits actual changes in the project and pushes pending commits to `sashank321/WiFiAnalyzer`, branch `main`. It does not implement features or create artificial activity. Clean runs create no commits. It continues until the task is disabled when the project is finished.

## What it includes

- Changes to project Python/Markdown files, requirements, and the listed root configuration files.
- Files under `docs/`, `scripts/`, `src/`, `tests/`, `notebooks/`, `packet_tracer/`, `reports/`, and `data/templates/`, subject to Git ignore rules for new files.
- The `.gitkeep` placeholders under `data/raw/` and `data/processed/`.

Other paths are left untouched. Secret/key filenames are excluded. Raw observations and processed datasets remain outside the commit scope. Review notebook outputs and report contents before saving material intended for automatic publication.

The job requires the expected remote and `main` branch, and stops on an unfinished Git operation, unresolved conflicts, an unexpected staged file, whitespace errors, or remote changes that are absent locally. It never force-pushes or automatically merges/rebases. Existing GitHub CLI authentication supplies the credential without storing a token in these scripts.

## Runtime requirements

The PC must be powered on, the configured Windows user must be signed in, and Internet/GitHub access must work. The task runs hidden with normal user privileges and no stored password. Windows is configured to catch up missed starts when available; a missed run may therefore execute after 9 PM. Authentication or Git failures remain in the log for review, and the next daily run tries again.

Keep developing inside this `WiFiAnalyzer/` checkout. Changes in the separate presentation `project/` folder are not synchronized by this job. If the checkout moves, disable the old task and register the new path.

## Preview and inspect

From this checkout in PowerShell:

```powershell
& .\scripts\daily_git_sync.ps1 -Preview
& .\scripts\register_daily_sync.ps1 -Preview
Get-ScheduledTask -TaskName 'WiFiAnalyzer-Daily-Git-Sync'
Get-ScheduledTaskInfo -TaskName 'WiFiAnalyzer-Daily-Git-Sync'
Get-Content -LiteralPath .git/daily-git-sync.log -Tail 40
```

Preview mode does not stage, commit, fetch, or push. The log is created on the first actual run under `.git/`, outside tracked content. A task result of zero indicates the last process succeeded; inspect the log to confirm what it did.

## Stop when finished

```powershell
Disable-ScheduledTask -TaskName 'WiFiAnalyzer-Daily-Git-Sync'
```

To resume explicitly:

```powershell
Enable-ScheduledTask -TaskName 'WiFiAnalyzer-Daily-Git-Sync'
```

Disabling the task does not change Git history or delete files.

References: [Microsoft task registration](https://learn.microsoft.com/en-us/powershell/module/scheduledtasks/register-scheduledtask), [task settings](https://learn.microsoft.com/en-us/powershell/module/scheduledtasks/new-scheduledtasksettingsset), and [Git push behavior](https://git-scm.com/docs/git-push).
