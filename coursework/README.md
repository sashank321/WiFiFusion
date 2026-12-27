# WiFiAnalyzer

The Phase 1 FDBT downloader, dashboard, and runbook are in this workspace. Launch the dashboard in PowerShell 7 with `& ./downloader/open_dashboard.ps1`. See [Phase 1: two Wi-Fi paths](docs/FDBT_PHASE_1.md) and the [system-wide bonding lab](docs/SYSTEMWIDE_BONDING.md). The sibling `WiFiAnalyzer` folder is a separate Git checkout.

Wireless Network Performance Analyzer for the Computer Networks and Network Programming course (CO4).

WiFiAnalyzer will combine timestamped Wi-Fi observations, local TCP throughput measurements, an explainable prediction model, and channel advice. A separate Cisco Packet Tracer exercise will demonstrate a three-access-point WLAN.

## Current status

The [single-radio Linux experiment](dual_wifi/README.md) has passed two simulated Wi-Fi association and transfer tests. The physical Intel AX211 still requires a native Linux test. This experiment runs separately from the Windows downloader.

The Phase 1 download engine, controlled file server, and telemetry inspector are available. Physical two-radio validation needs two connected Wi-Fi adapters. The Wi-Fi logger, channel advisor and iperf3 measurement tool are ready. The model script is ready too, but it has no measurements to learn from yet. The Packet Tracer topology is later work.

Review decks are in `presentations/`, with their preparation assets under `presentations/source/`. Test runs and lab caches are in `work/`.

## What we are building

| Component | Planned behavior | Status |
| --- | --- | --- |
| FDBT downloader | Download ranges of one file over separate Windows adapters with per-path telemetry | Implemented, hardware demo pending |
| Wi-Fi logger | Python on Windows or WSL calls `netsh.exe`, saving observations every 60 seconds | Implemented: `scripts/wifi_logger.py` |
| Throughput measurement | Repeat `iperf3` TCP tests against a wired LAN server at several distances | Tool ready: `scripts/measure_throughput.py`. No measurements collected yet |
| Prediction | Linear regression from connected signal percentage to throughput; compare with a mean baseline | Script ready: `scripts/train_model.py`. No results until measurements exist |
| Channel advisor | Rank 2.4 GHz, 20 MHz candidate channels 1, 6, and 11 using nearby AP overlap | Implemented: `scripts/channel_advisor.py`. Effect on speed not tested |
| WLAN demonstration | Three APs, wireless clients, association checks, and successful pings in Packet Tracer | Planned |

Signal percentage, connected Rx/Tx link rates, and measured TCP throughput are different values. Only measured `iperf3` throughput will be the model target. Channel crowding is an estimate from visible APs; a speed improvement needs a separate before-and-after measurement.

## Start here

1. Follow [SETUP.md](docs/SETUP.md) to prepare WSL, Python, and iperf3.
2. Confirm that Windows Wi-Fi observations are accessible and that the client can reach a wired test server.
3. Try the logger with `python scripts/wifi_logger.py --scans 3 --interval 15`. It saves to `data/raw/`; columns are explained in the [data dictionary](docs/DATA_DICTIONARY.md).
4. Collect a small pilot before building the model. Follow the [experiment protocol](docs/EXPERIMENT_PROTOCOL.md).
5. Work through [ROADMAP.md](docs/ROADMAP.md); each stage has an acceptance check.

For a quick Windows prerequisite check, run this from the project folder in PowerShell:

```powershell
& .\scripts\check_setup.ps1
```

The checker reports available tools without installing software or starting network tests. It does not verify Wi-Fi permissions, a working WSL distribution, server reachability, or Packet Tracer installation. See the setup guide if PowerShell blocks local scripts.

For the planned WSL development environment, after installing the prerequisites:

```bash
cd coursework   # from the repository root
python3 -m venv .venv-wsl
source .venv-wsl/bin/activate
python -m pip install -r requirements.txt
```

The Python dependencies support the later analysis stage. The first logger should use Python's standard library. FDBT runs in Windows PowerShell 7.4+ and does not need Python or WSL.

## Repository layout

```text
coursework/
  README.md
  requirements.txt          Analysis dependencies; not yet locked or installed
  docs/
    SETUP.md               Windows/WSL setup and troubleshooting
    ROADMAP.md             Build order and completion checks
    EXPERIMENT_PROTOCOL.md Repeatable measurement and evaluation plan
    DATA_DICTIONARY.md     Fields, units, joins, and missing-value rules
    PACKET_TRACER_GUIDE.md Steps, settings and checklist for the three-AP WLAN
  scripts/
    check_setup.ps1        Windows prerequisite check
    wifi_logger.py         Records nearby access points and the current connection
    channel_advisor.py     Compares 2.4 GHz channels 1, 6 and 11 from those recordings
    measure_throughput.py  Runs iperf3 with a signal reading before and after each test
    train_model.py         Compares a signal-only model with always guessing the average
  tests/                   Run with: python -m unittest discover -s tests
  downloader/              FDBT client, controlled server, and telemetry inspector
  data/
    templates/             Header-only CSV templates; no fabricated results
    raw/                   Local command output and iperf3 JSON; ignored by Git
    processed/             Local cleaned measurement tables; ignored by Git
  notebooks/               Reserved for analysis
  packet_tracer/           Reserved for the final .pkt topology
  reports/                 Reserved for figures and evaluated results
  presentations/           Review decks; source assets are ignored by Git
  output/                  Dual-Wi-Fi lab images and results
  tools/                   Helper scripts; run them from this folder
  work/                    Lab caches, benchmark JSON and past runs; ignored by Git
```

Empty directories are intentional; they do not represent completed features.

## Measurement and evaluation plan

- Use one Windows Wi-Fi laptop, one test AP, and a second computer connected to the LAN by Ethernet.
- Start with proposed positions of 1, 3, 5, 8, and 10 metres, adjusting them to the available room.
- Keep the AP, band, channel width, test duration, traffic direction, and client settings consistent; record obstacles and changes.
- Pair connected-interface readings with individual throughput tests. Background scans alone may be too far apart for pairing.
- Hold out complete collection sessions for evaluation. Report MAE in Mbps and compare with a predictor using the training-set mean.
- Keep Packet Tracer connectivity evidence separate from physical throughput measurements.

The pilot will determine how many observations we can collect and whether signal alone is useful for prediction. No accuracy or throughput improvement is guaranteed.

## GitHub destination

The presentations reference [sashank321/WiFiAnalyzer](https://github.com/sashank321/WiFiAnalyzer). This local folder is not currently a Git checkout, and the remote contents have not been verified during this preparation. See the setup guide before connecting this folder to an existing repository.

## Team

Guide: Dr. Lalitha Surya Kumari.

| Member | Student ID |
| --- | --- |
| K Hemani | 2510030146 |
| J Sasank | 2510030267 |
| D Mounika | 2510030270 |
| K Shanmukh | 2510030279 |

## Technical references

- [Microsoft: netsh WLAN commands](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/netsh-wlan)
- [Microsoft: WSL interoperability](https://learn.microsoft.com/en-us/windows/wsl/interop)
- [Microsoft: Wi-Fi access and location consent](https://learn.microsoft.com/en-us/windows/win32/nativewifi/wi-fi-access-location-changes)
- [ESnet: iperf3 command documentation](https://software.es.net/iperf/invoking.html)
- [scikit-learn: evaluating estimator performance](https://scikit-learn.org/stable/modules/cross_validation.html)

These references support the setup and planned method; they are not evidence of completed implementation.
