# About this repository's history

Some commit dates in this repository are not evidence of when work happened. This page says which ones, and what to rely on instead.

## Dates that are not reliable

The 11 commits from `a0c5b93` to `a1a1939` are dated one per day, from 30 November to 10 December 2026. Those dates were set when the commits were created. They do not record when the work was done.

- Every one of the 11 has a time ending in `:00` seconds, and its author date equals its committer date.
- GitHub received all 11 in a single push on 3 December 2026 at 16:23 UTC (21:53 IST), and [CI ran on `a1a1939`](https://github.com/sashank321/WiFiFusion/actions/workflows/ci.yml?query=branch%3Amain) at that time. `a1a1939` is dated 10 December. Seven of the 11, `90ec9b6` to `a1a1939`, carry dates later than the push that contained them.

All that is known from the public record is that the 11 commits existed by 3 December 2026, 16:23 UTC. Do not use their dates to show a schedule, daily progress or time spent.

## What is reliable

- **Push and CI times on GitHub.** GitHub records these itself. They show the latest time by which a commit existed.
- **The dates of `8edec21` (22 November), `00e186c` (22 December), `235ee76` and `6f29e3f` (26 December).** Each is within about a minute of when GitHub received it. A commit date shows when the commit was made, not when all the work in it was done.
- **The content of each commit.** The files and diffs are what was published.

## Other things to know when reading the history

- **Imported code.** The desktop app began as an import of [Plexo](https://github.com/anmolkapil/plexo) by Anmol Kapil, under the MIT licence. `a0c5b93` adds that code with the first WiFiAnalyzer changes already applied, in one commit of about 70,000 lines. Its size is not a measure of work done in this project. See [LICENSE](LICENSE).
- **A bundled commit.** `00e186c` changes 124 files and combines engine changes, coursework and the handoff document, so they cannot be reviewed or reverted separately.
- **No pull requests.** Every commit up to and including `6f29e3f` reached `main` without a pull request.
- **Failing CI.** CI failed on every push to `main` that ran it: `a1a1939`, `00e186c` and `6f29e3f`. In all three runs the `ci` and `E2E (smoke)` jobs failed and `Windows torrent engine` passed. The word "validated" in the title of `00e186c` is not backed by a passing CI run.

## What was done about it

The published history has not been rewritten to hide or correct any of this. The commits keep their original dates and hashes, and this page is the correction. GitHub's record of pushes to `main` shows no force-push as of 26 December 2026.

From here on, commits use the real time and changes go through pull requests. The rules are in [CLAUDE.md](CLAUDE.md) and [CONTRIBUTING.md](CONTRIBUTING.md).

## Check it yourself

```bash
git log --format='%h %aI %cI %s' 8edec21..a1a1939
gh run list -R sashank321/WiFiFusion --workflow CI --branch main --json createdAt,headSha,conclusion
gh api repos/sashank321/WiFiFusion/activity --jq '.[] | [.timestamp, .activity_type, .ref, .after] | @tsv'
```
