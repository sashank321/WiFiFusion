# WiFiFusion

WiFiFusion is a desktop download manager. It can split a compatible download into ranges and use selected Wi-Fi, Ethernet, or USB tether connections to fetch them.

**Built on [Plexo](https://github.com/anmolkapil/plexo) by [Anmol Kapil](https://github.com/anmolkapil)**, used under the MIT licence. Most of the app and its download engine come from Plexo. WiFiFusion is a separate, modified version maintained by [sashank321](https://github.com/sashank321). [NOTICE.md](NOTICE.md) lists what was imported and what was changed here, and [HISTORY.md](HISTORY.md) explains how the project got here.

## Project handoff

See [HANDOFF.md](HANDOFF.md) for implementation details, benchmark evidence and remaining coursework. [Coursework source](coursework/) includes the FDBT and system-wide prototypes.

## Desktop app

- Start a transfer from a file URL and manage it in the download queue.
- View live transfer speeds by adapter and inspect the completed transfer breakdown.
- Use an OLED-black interface with an animated indigo gradient and reduced-motion support.

Download performance depends on the connections and file server. Adapter activity is visible in the app.

## Run from source

Use Node.js 22.13 or later and npm 9 or later. Run npm ci and npm run build, then double-click Open WiFiAnalyzer.cmd on Windows.

```sh
npm ci
npm run dev
```

See the [changelog](docs/changelog.js) for changes in the desktop app.

## Project context

Computer Networks CO4 project: Wi-Fi measurements using WSL and netsh, iperf3 throughput prediction, channel recommendation, and a Packet Tracer WLAN. That coursework analyzer is called WiFiAnalyzer and is separate from the WiFiFusion app.

## Attribution

The desktop app is a modified copy of [Plexo](https://github.com/anmolkapil/plexo), copyright (c) 2026 Anmol Kapil. See [LICENSE](LICENSE) for the copyright and permission notice, and [NOTICE.md](NOTICE.md) for the details.
