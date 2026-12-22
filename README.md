# WiFiFusion

WiFiAnalyzer is the desktop download manager in WiFiFusion. It can split a compatible download into ranges and use selected Wi-Fi, Ethernet, or USB tether connections to fetch them.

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

Computer Networks CO4 project: Wi-Fi measurements using WSL and netsh, iperf3 throughput prediction, channel recommendation, and a Packet Tracer WLAN.

## Attribution

The desktop app builds on an existing MIT-licensed download engine. See [LICENSE](LICENSE) for the original copyright and permission notice.
