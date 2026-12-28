# Working in this repository

WiFiFusion is an Electron, React and TypeScript download manager that can split a download across several network connections. It began as an import of the MIT-licensed Plexo. `coursework/` holds separate Computer Networks coursework.

Read [CONTRIBUTING.md](CONTRIBUTING.md) for setup, tests and releases, [HANDOFF.md](HANDOFF.md) for status and measurements, and [HISTORY.md](HISTORY.md) before relying on any commit date.

## Rules

1. **Branch and pull request.** Never commit or push directly to `main`. Merge only when every CI check is green: `ci`, `E2E (smoke)` and `Windows torrent engine`.
2. **Small commits.** One logical change each, with a descriptive title and a body saying why. Do not mix app, coursework and documentation changes. Reference the issue: `Refs #n` in commits, `Fixes #n` in the PR that finishes it.
3. **Real commit times.** Commit work when it is done. Never set, script or backdate author or committer dates.
4. **Credit AI help.** End every AI-assisted commit message with a co-author trailer naming the model that did the work:

   ```
   Co-Authored-By: Claude <model name and version> <noreply@anthropic.com>
   ```

5. **Evidence for claims.** Link each claim in a PR to a check run, a results table or a file diff. "Validated" and "passing" need a green check. Say plainly what failed or was not tested.
6. **Speed claims.** Do not claim that combining physical connections is faster until it beats the best single connection by at least 15% in at least four of five paired runs. Until then, report the measurements, including the losses. Results from simulated or rate-limited paths must be labelled as such.
7. **P0 freeze.** No new features, download sources or presentations while any issue titled `[P0]` is open. Check with `gh issue list --search "[P0] in:title"`.
8. **No private data.** Never commit or post network names, IP or MAC addresses, phone identifiers, personal emails, local usernames, credentials or raw network captures. Reserved example addresses and loopback in tests are fine.
9. **Known failures become issues.** Open one instead of leaving a failure out of the report.

Do not change repository settings, publish a release or rewrite published history unless the owner asks for it.

## Commands

Node.js 22.13+ and npm 9+. `package.json` is the full list.

```bash
npm ci                   # install; also downloads Electron and applies patches/
npm run dev              # run the app in development
npm run build            # typecheck, then build into out/
npm run lint
npm run typecheck
npm run format:check     # npm run format fixes what it reports
npm run test:unit        # pure functions, a few seconds
npm run test:e2e:smoke   # the end-to-end tests CI runs on a PR
npm run test:e2e         # everything, including @disk and @chaos
npx playwright test e2e/lifecycle.spec.ts   # one file
```

Before opening a PR, run lint, typecheck, unit tests, format check and the smoke tests. On Windows, if git checks files out with CRLF line endings, use `npx prettier --check --end-of-line auto <files>`.

## Where things are

- `src/main/download/`, `src/main/network/`: the download engine and adapter handling. Resume, retry and stall logic guards against corrupt files, so explain the reasoning behind any change.
- `src/preload/`, `src/shared/`, `src/renderer/src/`: the bridge, shared types and the interface.
- `e2e/`: Playwright tests that drive the built app. Retries are off on purpose; do not hide a flaky test with one.
- `extension/`: the browser extension, parked. `docs/`: the landing page and changelog.
- `coursework/`: outside the app's lint, typecheck, format and tests, so a green check says nothing about it. Test it separately and say how.
