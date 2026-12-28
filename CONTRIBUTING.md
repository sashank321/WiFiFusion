# Contributing to WiFiFusion

Thanks for taking a look at WiFiFusion. The working rules, for people and AI agents alike, are in [CLAUDE.md](CLAUDE.md). This page covers setup, tests and releases.

## Setup

```bash
git clone https://github.com/sashank321/WiFiFusion.git
cd WiFiFusion
npm ci
npm run dev
```

Requires Node.js 22.13+ and npm 9+, on Windows, macOS, or Linux.

## Packaging

Run packaging commands on the corresponding operating system. Packages are written to `dist/`.

- **macOS**: `npm run build:mac` creates Intel and Apple silicon `.dmg` and `.zip` packages. Unpacked apps are in `dist/mac/WiFiFusion.app` and `dist/mac-arm64/WiFiFusion.app`.
- **Windows**: `npm run build:win` creates one installer for x64 and ARM64. `npm run build:unpack` creates an unpacked app for the current architecture; run `dist/win-unpacked/wififusion.exe`.
- **Linux**: `npm run build:linux` creates AppImage, `.deb`, `.rpm` and `.tar.gz` packages for x86_64 and ARM64. RPM packaging requires `rpmbuild`; the release workflow installs it through the `rpm` package.

Local builds are unsigned unless signing credentials are configured.

## Browser extension

The extension is parked until the desktop app ships. It has never been published, and normal builds of the app don't listen for it. Before it returns, its privacy page must explain why it needs access to every website and to cookies.

To work on it, run the app with its bridge switched on, and build both browser variants:

```bash
WIFIFUSION_EXTENSION=1 npm run dev
npm run build:extension
```

For Chrome, enable **Developer mode** at `chrome://extensions`, choose **Load unpacked**, and select `extension/dist/chrome`.

For Firefox, open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, and select `extension/dist/firefox/manifest.json`. Temporary add-ons are removed when Firefox restarts.

Keep WiFiFusion running to test download capture. Rebuild and reload the extension after changing its source.

## Workflow

1. Pick or open an issue. While any issue titled `[P0]` is open, there are no new features, download sources or presentations.
2. Create a branch from `main`. Don't commit to `main` directly.
3. Make small commits that say what changed and why, and reference the issue (`Refs #n`). Use real commit times. End AI-assisted commits with the co-author trailer described in [CLAUDE.md](CLAUDE.md).
4. Open a pull request, fill in the template, and put `Fixes #n` in it if it finishes the issue.
5. Merge only when every check is green.

## Before opening a PR

```bash
npm run lint
npm run typecheck
npm run format:check
npm run test:unit
npm run test:e2e:smoke
```

If the format check flags something, `npm run format` fixes it.

CI runs on every pull request to `main`, as three checks:

- `ci`: lint, typecheck, unit tests and format check.
- `E2E (smoke)`: the smoke tests on Linux, then a Linux package build.
- `Windows torrent engine`: the torrent engine, sparse file and adapter binding tests on Windows.

The full end-to-end suite runs nightly on Linux and Windows. `coursework/` and `docs/` are outside lint and the format check, and none of these checks test the coursework. Say in the PR how you checked changes there.

In the PR description, say how you checked your change by hand (file size, type of server, kinds of connection). Link the evidence for each claim: a check run, a results table or a file diff. Leave out network names, IP addresses, phone identifiers and other private data.

A claim that combining physical connections is faster needs at least a 15% gain over the best single connection in at least four of five paired runs. Report runs that were slower too.

## Unit tests

`test/unit/` checks pure functions with Vitest: no app, no build, no network. Every one runs on every pull request, so they carry no `@smoke` tag. A test that needs the running app, real sockets, external tools or a check on Windows as well as Linux belongs in `e2e/`.

```bash
npm run test:unit                               # all of them
npx vitest test/unit/scheduler.spec.ts          # one file, again on every change
```

## End-to-end tests

On Linux, Electron needs a display even when the test window is hidden. In a headless environment, install Xvfb and run:

```bash
xvfb-run --auto-servernum --server-args="-screen 0 1280x1024x24 -noreset" npm run test:e2e:smoke
```

`e2e/` drives the real built app through the same `window.wififusion` API the renderer uses, against a local test server that can drop, stall, corrupt or hold any response at an exact byte. Every test also runs automatic checks: a `completed` download must match the source byte for byte, and anything else must leave no file, part files or open handles behind. The app's window stays hidden while tests run.

```bash
npm run test:e2e:smoke          # smoke tests run on every PR
npm run test:e2e                # everything, including @disk and @chaos
WIFIFUSION_CHAOS_RUNS=50 npx playwright test e2e/chaos.spec.ts   # more random sequences
WIFIFUSION_CHAOS_SEED=<seed> npx playwright test e2e/chaos.spec.ts  # replay a chaos failure
```

Tests build the app first; set `WIFIFUSION_E2E_SKIP_BUILD=1` when `out/` is already fresh. Known bugs are written as `test.fail(...)` — when a fix lands, Playwright reports the test as unexpectedly passing, and the marker comes off. Retries are deliberately off: a download test that passes only on a retry has found a race.

### Torrents, Usenet and Telegram

Normal builds leave torrent, Usenet (NZB) and Telegram downloads out. The code is still here. To build, run or test with them, set `WIFIFUSION_TORRENTS=1`, `WIFIFUSION_USENET=1` or `WIFIFUSION_TELEGRAM=1`:

```bash
WIFIFUSION_TORRENTS=1 npx playwright test e2e/torrent.spec.ts
WIFIFUSION_TELEGRAM=1 npx playwright test e2e/telegram.spec.ts
WIFIFUSION_USENET=1 npx playwright test e2e/nzb.spec.ts
```

The nightly run does this too, with all three on. `Windows torrent engine` checks the torrent packages on every pull request.

These switches are for development. To ship a build with torrents, move `webtorrent`, `bittorrent-peerid` and `fs-chunk-store` back to `dependencies` and update `scripts/check-torrent-package.mjs`. Torrents and Usenet need their links and file types back in `electron-builder.yml` for "Open with", and the extension needs the `wififusion` link type there to start the app on macOS and Linux. Before shipping any of the three, check `npm audit` without `--omit=dev`: its packages have known security problems and are bundled into that build.

## Making changes

- Keep PRs focused — one fix or feature per PR is easier to review than a bundle of unrelated changes.
- Match the existing code style (enforced by `eslint`/`prettier`, run `npm run format` before committing).
- If you're changing download/networking behavior (`src/main/download/`, `src/main/network/`), explain the reasoning in the PR — a lot of the logic there (resume/retry/stall handling) exists to avoid subtle data-corruption bugs, so tradeoffs matter more than usual.
- UI changes: a screenshot or short screen recording in the PR description is very helpful.

## Releasing

This project has not published a release yet (as of 26 December 2026). The steps below describe what the release workflow is set up to do.

A release ships WiFiFusion for macOS (Apple silicon and Intel `.dmg`), Windows (one installer for x64 and ARM64) and Linux (AppImage, `.deb`, `.rpm` and `.tar.gz`, x86_64 and ARM64). The download page (`docs/`, made for GitHub Pages, which is not turned on for this repository yet) reads them from the latest GitHub Release and labels each one from its file name (`docs/downloads.js`), so keep the naming in `electron-builder.yml` intact.

First bump the version and add its entry at the top of `docs/changelog.js`, in one PR. The entry becomes the release notes, and a tag without one stops before building.

```bash
npm version <version> --no-git-tag-version     # e.g. 1.0.0-rc.16
# add the v<version> entry to docs/changelog.js, open the PR, merge it
git checkout main && git pull
git tag v<version> && git push origin v<version>
```

The tag runs `.github/workflows/release.yml`: it builds every OS and leaves a draft GitHub Release with the changelog entry and the downloads table. Check the draft and publish it. Publishing is what ships it: it becomes the Latest release, and within a few hours every running WiFiFusion downloads it in the background and offers a restart. Leave rc releases unmarked as pre-release: the app only updates to Latest, which a pre-release never is. Mark one pre-release (a beta after 1.0, say) to keep it from everyone's automatic updates. A build to throw away? Delete the draft and the tag.

Besides the downloads, a release carries what the app's updater reads (`src/main/updater.ts`): the `latest*.yml` channel files, the macOS `.zip`s and the blockmaps. `scripts/release-notes.mjs --files` lists them; the download page ignores them.

macOS only installs signed updates. The release workflow signs and notarizes the Mac build when these repository secrets are set: `MAC_CERTIFICATE_P12_BASE64` and `MAC_CERTIFICATE_PASSWORD` (a Developer ID Application certificate), and `APPLE_API_KEY_P8`, `APPLE_API_KEY_ID` and `APPLE_API_ISSUER` (an App Store Connect API key). Without them a Mac that finds an update sends you to the website for it.

### Sentry for desktop releases

Use one Electron project for all platforms and processes. The release workflow reads the public `SENTRY_DSN` at build time. Set `SENTRY_AUTH_TOKEN`, `SENTRY_ORG` and `SENTRY_PROJECT` for that same project to upload hidden source maps. The build injects matching Debug IDs into each JavaScript bundle and map. Uploads use the release `wififusion@<package version>`. The packager excludes the maps. The upload token is available only to the upload step.

The main process owns the destination, consent check and outgoing envelope allowlist in `src/main/reporting.ts`. The renderer uses the Electron SDK’s global handlers and its sandbox-compatible preload bridge. Electron SDK 8.4.0 defaults to a disk queue of 30 envelopes for 30 days with startup replay. Its transport exposes send/flush and its store exposes push/unshift/shift, without a live purge or replay cancellation operation. WiFiFusion uses the SDK’s direct `makeElectronTransport` instead. Failed sends leave no offline backlog. Turning reporting off drops subsequent events and removes the empty local run marker. An interrupted run can include a force quit or power loss.

`npx playwright test e2e/reporting.spec.ts` exercises the real SDK against an ephemeral loopback sink. An unpackaged test build accepts a port in `WIFIFUSION_E2E_SENTRY_PORT`. Packaged builds use the compiled DSN. `DO_NOT_TRACK=1` takes precedence in both.

In Sentry, create a saved issue view for new and regressed production errors, filtered by `level:[error,fatal]`, and alert on new or regressed issues in that view. A second view for `level:warning` can group routine failures by the `cause` tag. Compare counts by release, operation and OS. These are event counts from consenting installations.

## Reporting bugs

Open a GitHub issue with:

- Operating system and version
- What you were downloading (URL if it's public, or roughly: file size, server type)
- Which kinds of network connection were involved (Wi-Fi, Ethernet, USB tether)
- Console/error output if there was a crash

Issues are public. Remove network names, IP addresses, phone identifiers and private links first.

## Ideas / feature requests

New features wait until the `[P0]` issues are closed. Open an issue to discuss before writing a lot of code — happy to talk through approach first, especially for anything touching the chunking/resume logic.
