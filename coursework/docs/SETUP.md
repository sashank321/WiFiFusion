# Development setup

## Equipment

- A Windows laptop with a working Wi-Fi adapter.
- A test AP/router whose settings can be recorded.
- A separate computer connected to the LAN by Ethernet to run the iperf3 server.
- Access to Cisco Packet Tracer for the simulation stage.

Use the test network and equipment available for the course. Router channel changes are manual administrator actions; they are outside the collector's scope.

## 1. Check Windows tools

Open PowerShell in the project folder:

```powershell
& .\scripts\check_setup.ps1
wsl --list --verbose
netsh.exe wlan show interfaces
netsh.exe wlan show networks mode=bssid
```

Read the last two outputs locally: they can contain network names and device identifiers. Confirm that there is a connected Wi-Fi interface and that signal/channel fields are available. An empty result or permission error is not a valid zero-signal reading.

If local script execution is blocked, use the three individual diagnostic commands above. The checker is optional; no execution-policy change is required for the project.

## 2. Prepare WSL

The presentation's planned runtime is Python inside Ubuntu on WSL, calling Windows `netsh.exe` through interoperability. Follow [Microsoft's WSL installation instructions](https://learn.microsoft.com/en-us/windows/wsl/install) if no distribution is installed. Installation may need an administrator terminal and a restart.

In Ubuntu/WSL, install the development tools:

```bash
sudo apt update
sudo apt install python3 python3-venv python3-pip iperf3 git
```

Use Python 3.10 or newer for this starter setup. Check both the Linux tools and Windows interoperability:

```bash
python3 --version
iperf3 --version
netsh.exe wlan show interfaces
netsh.exe wlan show networks mode=bssid
```

If `netsh.exe` is not found, try `/mnt/c/Windows/System32/netsh.exe`. If Windows executables cannot run, check [WSL interoperability](https://learn.microsoft.com/en-us/windows/wsl/interop).

## 3. Create the Python environment

From WSL:

```bash
cd coursework   # from the repository root
python3 -m venv .venv-wsl
source .venv-wsl/bin/activate
python -m pip install -r requirements.txt
python -c "import pandas, sklearn, matplotlib; print('Analysis imports OK')"
```

Do not share a virtual environment between Windows and WSL. If you choose to do analysis in Windows, install a working Python interpreter first, then use a separate environment in PowerShell:

```powershell
py -3 -m venv .venv-win
& .\.venv-win\Scripts\python.exe -m pip install -r requirements.txt
& .\.venv-win\Scripts\python.exe -c "import pandas, sklearn, matplotlib; print('Analysis imports OK')"
```

If `py` is unavailable but a real Python installation responds to `python --version`, use `python` for the first command. A Microsoft Store alias without an installed interpreter will not work. See [Python's virtual environment documentation](https://docs.python.org/3/library/venv.html).

The dependency list is an initial, unpinned analysis stack. Once the selected environment works, save its versions locally:

```bash
python -m pip freeze > requirements-lock.txt
```

Record the Python version as well. Review the lock file before sharing it; do not claim dependency reproducibility until installation has been verified. JupyterLab can be added later if notebooks are needed.

## 4. Verify the throughput path

On the Ethernet-connected server, install iperf3 and start:

```bash
iperf3 -s
```

On the Wi-Fi client in WSL, replace the example address with the server's actual LAN address:

```bash
SERVER_IP=192.168.1.10
mkdir -p data/raw/pilot
ping -c 4 "$SERVER_IP"
iperf3 -c "$SERVER_IP" -t 20 -J > data/raw/pilot/upload-01.json
iperf3 -c "$SERVER_IP" -t 20 -R -J > data/raw/pilot/download-01.json
```

For real measurements use the tool, which pairs each test with signal readings and never reuses a filename:

```bash
python scripts/measure_throughput.py --server 192.168.1.10 --distance 3 --location "test room"
```

It prints the command for the next position, so one session can cover several distances. It refuses to run if traffic to the server would not use Wi-Fi, for example because the laptop is also on Ethernet. To check the tool without a second computer, run `iperf3 -s` on the laptop and add `--self-test --server 127.0.0.1`. Those rows are marked `excluded`.

For tests run by hand: use new filenames for subsequent tests so the original results are preserved. Normal mode sends from client to server; `-R` reverses the direction. Keep upload and download measurements separate. See [ESnet's iperf3 reference](https://software.es.net/iperf/invoking.html).

Confirm successful JSON results and a non-error `end` summary. The planned throughput field is receiver `end.sum_received.bits_per_second / 1_000_000`, in decimal Mbps. Failed commands or JSON error objects must be logged as failures.

If the connection fails, check the server address, Ethernet link, server process, firewall access to TCP port 5201, and AP client-isolation settings. Ping can be blocked independently, so also inspect the iperf3 error. Do not disable the firewall as a general workaround.

WSL adds a virtual network path to the physical experiment. Record WSL mode/version and client/server iperf3 versions, and keep that path consistent across the campaign.

## 5. Troubleshoot scan access

If Windows denies access to Wi-Fi observations, inspect Windows Settings > Privacy & security > Location and the permissions applicable to the terminal or app. Also confirm Wi-Fi is enabled and the WLAN service/adapter are working. Microsoft documents the [location consent changes](https://learn.microsoft.com/en-us/windows/win32/nativewifi/wi-fi-access-location-changes).

`netsh` field names may be localized. Save an actual local output sample before implementing the parser. The parser must report an unsupported format rather than silently emit missing or invented values. A scan can also reflect cached observations; save the command timestamp and avoid claiming continuous RF capture.

## 6. Connect Git only after checking the existing repository

This folder was not a Git checkout when the preparation files were added. The presentation lists `https://github.com/sashank321/WiFiAnalyzer` as the destination; its current contents are unverified.

Before publishing, inspect that repository and its history. If it already contains commits, clone it to a separate working folder and copy the reviewed preparation files into that checkout. Reconcile existing files before committing. Avoid initializing unrelated history here and forcing it over the existing remote.

The included `.gitignore` keeps environments, raw observations, processed datasets, and presentation scratch assets out of future commits. Review staged files before sharing; use sanitized examples for public data.

## Preparation-time observations

On 29 November 2026, in the Codex session used to prepare these files:

- Git, Node, and uv executables were found.
- `python --version` hit an inaccessible Windows Store alias, and `py` reported no installed interpreters.
- iperf3 was not found on the Windows PATH.
- WSL enumeration returned `E_ACCESSDENIED` in the restricted session. Distribution availability remains unverified; this does not establish that WSL is absent.

No software was installed and no throughput measurements were performed during preparation.
