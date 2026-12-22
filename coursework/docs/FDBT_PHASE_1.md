# FDBT Phase 1: one file across two Wi-Fi links

The demo uses the built-in Windows Wi-Fi adapter and a second Wi-Fi adapter, typically USB. Connect each one to a different test Wi-Fi network with IPv4 reachability to the same file server. Use separate subnets where possible and record whether the two networks share an uplink. For this phase, the downloader aggregates HTTP connections for a selected file. Windows and other applications retain their normal routing.

## Open the dashboard

From the project folder in PowerShell 7.4 or later, with Node.js 20 or later installed:

```powershell
& ./downloader/open_dashboard.ps1
```

Open the printed dashboard address, normally `http://127.0.0.1:4173`, and keep the PowerShell window running. Choose **Test download** to try the bundled server. For the hardware demo, keep the built-in adapter on Wi-Fi A and connect a second USB Wi-Fi adapter to Wi-Fi B. In **Wi-Fi / USB**, open **Connect a Wi-Fi adapter** to choose a Windows adapter and a saved network. Save any new network credentials in Windows Settings. Refresh until both adapters have IPv4 addresses, select Link A and Link B, paste a file URL, and start the download. Select **Use Link A only for comparison** for a single-adapter baseline. If the Windows Wi-Fi service is unavailable to the dashboard, connect the adapters from Windows and refresh. [Windows Native Wi-Fi connection API](https://learn.microsoft.com/en-us/windows/win32/api/wlanapi/nf-wlanapi-wlanconnect).

The dashboard accepts direct HTTP(S) URLs and follows redirects. SHA-256 is optional. Without a reference digest, the dashboard calculates and displays the file's digest. It shows **SHA-256 verified** only if a supplied digest matches. Links that need a browser login or a download button require a direct file URL that the downloader can access independently.

### Use a phone as the second link

Keep the laptop on Wi-Fi A and connect the phone over a USB data cable. Enable USB tethering on the phone. In **Wi-Fi / USB**, refresh, choose **USB tether / Ethernet** for the second connection type, and select the newly appeared Windows adapter for Link B. The adapter description and IPv4 address help distinguish the phone from existing virtual Ethernet adapters.

Some Android phones can share Wi-Fi B over USB. To check which upstream is in use, turn off mobile data on the phone, keep it connected to Wi-Fi B, and confirm Link B still completes file chunks. On an iPhone, USB Personal Hotspot uses cellular data. The dashboard verifies that the Ethernet link carried bytes. The mobile-data check confirms that the Android phone used its Wi-Fi upstream. [Android tethering](https://support.google.com/android/answer/9059108?hl=en-GB) · [Apple Personal Hotspot](https://support.apple.com/en-gb/guide/iphone/iph45447ca6/27/ios).

For a parallel run, the server must return valid ranges and a total size, and both paths must resolve to the same file. The downloader checks a common strong ETag or a supplied hash. It uses a full response on one adapter when a server ignores ranges, returns unusable range metadata, or provides neither a strong ETag nor a trusted digest. The result explains the fallback and uses the origin's filename when available. In parallel mode, a faster adapter can request larger ranges. Speed gains depend on both links reaching the file and having spare bandwidth beyond any shared bottleneck. [HTTP range requests](https://www.rfc-editor.org/rfc/rfc9110.html#name-range-requests).

For a compatible two-link run, each initial range probe is capped at 12 seconds. If one adapter is unreachable and the other provides valid ranges, the reachable adapter continues with range requests. During the transfer, timeouts measure inactivity. The engine honors short `Retry-After` delays across both adapters when an origin asks it to slow down.

The dashboard shows byte progress, per-link throughput and interface pin, range events, adapter RX, and the verification result. **Both links delivered** requires overlapping completed ranges across two verified interface pins. The evidence panel separately reports whether the digest matched its reference. Save the file and raw telemetry there. Fixture sessions also have the server's range log. Use **Cancel download** to stop an active transfer. The downloader removes the unfinished file and keeps recorded telemetry. Run files are saved locally under `work/fdbt-dashboard/`.

The frontend uses React Bits for its background, navigation, cards, actions, animated metrics, and event list. The component source and its license are in `downloader/ui/src/react-bits/`. The included browser build runs without npm. Rebuild after editing the frontend from `downloader/ui/`:

```powershell
npm.cmd ci
npm.cmd run build
```

## Implementation and evidence

1. **Discover and pin.** `fdbt.ps1` lists active IPv4 addresses and Windows interface indices. The downloader requires distinct interface indices in two-path mode. Each TCP socket is bound to the selected source IP and sets Winsock `IP_UNICAST_IF` before connecting. The log records the pin read back from Winsock and the actual local and remote socket endpoints. Browser and system proxies are bypassed for this transport. HTTPS uses .NET's normal certificate validation. [Microsoft Winsock socket options](https://learn.microsoft.com/en-us/windows/win32/winsock/ipproto-ip-socket-options).
2. **Probe and schedule.** Each adapter requests byte `0` and checks the origin's `206 Partial Content`, exact `Content-Range`, total size, and strong ETag. Eligible paths draw disjoint ranges from a shared queue. Each path runs one persistent HTTP connection at a time and gets a new range after completing one. Faster links can pick up more ranges. [Plexo's project README](https://github.com/anmolkapil/plexo#how-it-works) inspired the approach. [RFC 9110 range requests](https://www.rfc-editor.org/rfc/rfc9110.html#name-range-requests).
3. **Write and verify.** The client streams ranges into their exact file offsets. If a connection drops, it keeps the bytes written from the validated range and queues just the missing suffix. A transient failure gives the link a short cooldown so it can rejoin. Three consecutive failures retire the link, and each range has a retry limit. Invalid range headers or a changed file validator abort the transfer. The file becomes available after assembly and checksum processing. Use a fresh output path for each run.
4. **Inspect and benchmark.** The client prints per-path payload goodput during the transfer and writes the raw JSONL events. The inspector independently checks range coverage and byte accounting. Run A only, B only, and A+B under the same file and server settings, then report the measured medians over at least three repeats. Keep the failure demonstration out of the speed comparison.

## Run a controlled two-path demo

On a separate machine or server reachable through both Wi-Fi links, run the included Node.js fixture. Add the server's own listen address. Binding to `0.0.0.0` listens on every IPv4 interface, so restrict port 8080 to the lab clients if you use it. The fixture serves a deterministic binary, prints its SHA-256, and logs the remote address, port, requested offsets, and response completion. The `4` argument adds a small delay between blocks to make activity visible. Use one common delay setting across each benchmark series.

```powershell
node ./downloader/fixture.mjs 0.0.0.0 8080 64 4 | Tee-Object -FilePath fixture-server.jsonl
```

On the Windows laptop in PowerShell 7.4 or later:

```powershell
netsh.exe wlan show interfaces
& ./downloader/fdbt.ps1 -ListAdapters

# Replace the examples with the server host and its ready-line hash.
$url = 'http://192.168.50.10:8080/fixture.bin'
$sha = '<sha256 from fixture ready line>'
$ipA = '<IPv4 on the first Wi-Fi adapter>'
$ipB = '<IPv4 on the second Wi-Fi adapter>'

& ./downloader/fdbt.ps1 -Url $url -SourceIp @($ipA,$ipB) `
    -OutputFile ./work/fdbt-demo/dual-01.bin -Sha256 $sha
node ./downloader/inspect.mjs ./work/fdbt-demo/dual-01.bin.telemetry.jsonl
Get-FileHash ./work/fdbt-demo/dual-01.bin -Algorithm SHA256
```

Use the Windows Wi-Fi menu to connect each adapter. If both networks already have saved Windows profiles, `netsh.exe wlan connect name="<saved profile>" interface="<adapter name>"` selects the adapter explicitly. Use `netsh.exe wlan show interfaces` to verify both associations before starting the file transfer.

For a baseline, run the same command with `-SourceIp $ipA` or `-SourceIp $ipB` and distinct output names. If one link cannot reach the origin, fix that link's firewall, isolation, routing, or VPN settings before proceeding. An origin reachable only on one local subnet is insufficient. `-AllowNonWifi` enables a separately labelled wired/tethered pilot. The typical two-Wi-Fi run uses the default adapter type check.

For the full comparison, run the benchmark wrapper with the same URL, hash, and IPv4 addresses. It rotates the order of the three scenarios between rounds. Each session writes `runs.csv`, `medians.csv`, the files, and their telemetry under `work/fdbt-benchmarks/`. Physical runs also save Windows wireless association snapshots before and after. Keep the fixture host's server log alongside the client evidence. A recovered transfer with a path failure is excluded from speed medians. A three-round run saves nine copies of the file, so set aside enough disk space.

```powershell
& ./downloader/run_benchmark.ps1 -Url $url -Sha256 $sha -WifiA $ipA -WifiB $ipB
```

For a software-only test, start the fixture on `127.0.0.1` and use `-LoopbackFixture -SourceIp @('127.0.0.1','127.0.0.2')`. This exercises concurrent HTTP transfers and file assembly. It intentionally omits Winsock interface pins and hardware counters. Software fixture timings are for debugging and can reflect the server's artificial delay.

The benchmark wrapper can also start and stop its own controlled localhost server. One round is enough to check the workflow.

```powershell
& ./downloader/run_benchmark.ps1 -Fixture -Repeats 1
```

From the project folder, the regression checks cover cancellation, recovery, and integrity failures. Run them in a local PowerShell session with Node.js and PowerShell 7 installed. They start and stop their own localhost services.

```powershell
node ./downloader/tests/dashboard-smoke.mjs (Join-Path $PSHOME 'pwsh.exe')
node ./downloader/tests/transport-regression.mjs (Join-Path $PSHOME 'pwsh.exe')
node ./downloader/tests/compatible-download.mjs (Join-Path $PSHOME 'pwsh.exe')
```

## What to show at review

| Evidence | What to check |
| --- | --- |
| Windows Wi-Fi association | Two connected physical interfaces and separate APs. Keep raw SSIDs/BSSIDs local if they identify a private network. |
| Probe and connection events | Both interfaces return the same strong ETag and total size. Their actual source IPs and verified Winsock indices match the selected adapters. |
| Chunk ledger | Each link completes a nonzero share. Completed ranges cover the file once, with no gaps. Body reception windows overlap. |
| Samples and adapter counters | Show per-path payload Mbps, received and committed bytes, and Windows RX/TX counter deltas. Counters include background traffic and protocol overhead. |
| Independent origin evidence | Match range offsets and timing to the fixture log. Source IP/port correlation is direct on a routed lab network without NAT. If the two links use NAT or path attribution is disputed, capture on both Wi-Fi adapters and match TCP tuples from the `connection` events. |
| Integrity and failure handling | Match the client hash and `Get-FileHash` to the fixture hash. In a separate run, disconnect one Wi-Fi link after both probes succeed. Look for a failed chunk, the missing suffix queued for retry, continued transfer, and a matching final hash. |

Report file size, elapsed time, each path's completed bytes and contribution, aggregate Mbps, and benchmark settings. Shared upstream links and server limits can reduce or eliminate gains. A verified file completed after one path failed is a successful recovery test. It is distinct from the demonstration that both paths completed overlapping ranges.

## Verified in this workspace

On 1 December 2026, the controlled loopback run assembled and independently verified a 16 MiB file. The fixture recorded eight completed ranges from each source address. The inspector found 8 MiB from each path and 3.85 seconds of overlap between completed body windows. Separate runs verified the single-path baseline, recovery after a connection dropped mid-range, and rejection of missing range support, mismatched range headers, and a wrong SHA-256. Winsock pin set/readback passed on the one active Wi-Fi adapter. The full two-radio run and comparative throughput measurements are pending the second adapter.
