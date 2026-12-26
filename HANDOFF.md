# WiFiAnalyzer / WiFiFusion — project handoff

## Repository and launch

- Canonical GitHub repository: https://github.com/sashank321/WiFiFusion
- Development checkout on the original laptop: `../plexo`; published checkout: `../WiFiFusion` (both relative to this coursework directory).
- Published desktop source is at the repository root. The coursework research and prototypes are under `coursework/`.
- Install Node.js 22.13+ and npm 9+, then run `npm ci` and `npm run build` in the desktop source directory. On Windows, run `Open WiFiAnalyzer.cmd`. `npm run dev` starts development mode.

## Implementation

- Electron, React, TypeScript, Node.js, Tailwind and Zustand provide the desktop application and dashboard.
- The HTTP engine probes direct links, validates byte ranges and origin validators, binds connections to selected Windows adapters, reassigns work by measured speed, retries missing ranges and writes bytes at their correct offsets.
- Inspect `src/main/download`, `src/main/network`, `src/renderer/src` and `src/preload` in the desktop checkout.
- Winsock adapter binding uses Koffi. The UI reports progress, per-adapter byte counts, speeds, retries and completed downloads.
- For servers without range support, transfer through one connection. Test fixtures independently compare SHA-256 digests of finished files with known source bytes. A trusted reference checksum is required for independent verification of arbitrary files.
- The coursework directory includes the earlier FDBT dashboard, native dual-Wi-Fi experiments, system-wide relay/tunnel lab, CSV templates, roadmap and experiment protocol.

## Verification and remaining work

Controlled local paths, independently rate limited, demonstrated the following results. These measure file-transfer throughput against the fastest single source in the same test.

| File                  | Faster only | Combined | Throughput gain |
| --------------------- | ----------: | -------: | --------------: |
| 24 MiB, 4 + 3 MiB/s   |     6.107 s |  3.520 s |           73.5% |
| 128 MiB, 16 + 4 MiB/s |     8.431 s |  7.292 s |           15.6% |
| 758 MiB, 16 + 8 MiB/s |    47.647 s | 31.986 s |           49.0% |

The recorded December 12 targeted run passed 53 tests; a separate 92-test run and the opt-in 758 MiB test passed. Earlier runs exposed recovery and redundant-request failures. Run a fresh build and regression suite after additional changes. The 281 MB physical Wi-Fi/USB pilot had one paired gain of 33.5% and one loss of 22.8%; USB connectivity interrupted another run. Repeat the three-mode physical benchmark with a stable tether before claiming a repeatable physical gain of 15%.

The publication checkout passed all TypeScript checks and the Electron production build. Its scheduler, concurrency and quick-download suite reported 78 passed and 3 skipped.

Run from the desktop source directory:

```powershell
npm run typecheck
npm run build
npm run test:e2e -- e2e/bondingSpeed.spec.ts --workers=1
npm run test:e2e -- e2e/scheduler.spec.ts e2e/quickDownload.spec.ts e2e/liveNetworks.spec.ts e2e/integrity.spec.ts --workers=1
```

## Combining home Wi-Fi with phone data (December 2026)

These were short tests on one laptop (Intel AX211) and one Android phone. Speeds varied a lot between runs.

| Approach                                                 | Result                                                                                                       |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Wi-Fi Direct to the phone on the laptop's single adapter | Works, but 21.7 Mbps combined against 25.3 Mbps for home Wi-Fi alone. The two links used different channels  |
| USB tethering, test script                               | Median 30.2 Mbps combined against 21.0 Mbps alone; faster in two of three rounds                             |
| USB tethering, desktop app                               | One combined run at 29.8 Mbps; Wi-Fi-only runs at 23.1 and 26.3 Mbps                                         |
| Phone as a proxy over the same home Wi-Fi                | Works without a cable. Speed gain **not measured**: mobile data was only about 1-7 Mbps that evening         |
| The same proxy idea with a simulated phone, desktop app  | 9.1 s against 13.5 s for 40 MB. The file was also correct when the phone path died, froze or was unreachable |

Next step: repeat the phone proxy test when mobile data reaches 8 Mbps, using `tools/two-link-test.py`. Pass mark: 15% faster, in at least four of five pairs. If it passes, build a one-tap Android helper app. The research brief is in `docs/CABLE_FREE_RESEARCH_PROMPT.md`.

The remaining CO4 analysis work is to collect Windows Wi-Fi signal readings and paired iperf3 throughput, fit and evaluate linear regression against a training-mean baseline using held-out sessions, implement the channel overlap advisor, and build the three-AP Packet Tracer topology. See `coursework/docs/EXPERIMENT_PROTOCOL.md` and `coursework/docs/ROADMAP.md` in the published repository (`docs/` in the standalone local coursework folder). Those components are planned.

The eight-slide Canva review deck and its speaker notes are in the original project owner's Canva account. Local presentation files and raw network captures may contain team identifiers or network details; retain them privately.
