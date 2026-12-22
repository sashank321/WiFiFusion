# System-wide bonding lab

FDBT's file downloader splits a URL into HTTP ranges. To accelerate downloads started inside Windows apps, the Windows machine needs a gateway that can carry ordinary IP traffic over two uplinks. The lab exercises Glorytun UDP between a Linux gateway and relay. The client sends a regular HTTPS request through its default gateway. The relay routes it to the test origin and forwards the reply through the tunnel. The client and origin use standard TLS and a certificate trusted only by the lab command.

```text
Ordinary client ── gateway ══ 12 Mbps WAN A ══ relay ── HTTPS/UDP origin
                         ╚══  8 Mbps WAN B ══╝             │
               Direct baseline client ─── 12 Mbps ────────┘
```

## Run locally

Use an x86-64 Linux host with `ip`, `tc`, `sysctl`, `unshare`, `curl`, `openssl`, Python 3.11+, and a kernel with network namespaces, veth, TUN, TBF and netem. Run from the project directory in WSL Ubuntu or Linux. The lab creates its own network and mount namespaces, uses generated keys and fixture data, and removes the temporary network and processes on exit. Internet access is needed to fetch the pinned tunnel release. The benchmark itself uses an isolated origin in the lab.

```bash
mkdir -p work/systemwide-tools
curl --fail --location \
  https://github.com/angt/glorytun/releases/download/v0.3.1/glorytun-0.3.1-x86_64-linux-musl.bin \
  --output work/systemwide-tools/glorytun-0.3.1
chmod +x work/systemwide-tools/glorytun-0.3.1

sudo unshare --mount --propagation private -- \
  python3 systemwide/lab/run.py \
  --glorytun work/systemwide-tools/glorytun-0.3.1 \
  --report work/systemwide-lab/latest.json
```

Use `--trials 1` for a quick check. The runner verifies the release binary's SHA-256 before execution. The default three trials compare direct 12 Mbps, WAN A only through the tunnel, WAN B only through the tunnel, and both WANs through the tunnel. Use payload Mbps for throughput comparisons. WAN counters include encrypted framing, keepalives, and retransmissions.

The JSON records elapsed time, payload SHA-256, WAN RX/TX, and the origin's request log. The independent-path target is a median throughput gain of at least 20% over the fastest single-link baseline. The lab measures an extra 70 ms RTT on WAN B with both paths active and with WAN B on standby. Standby mode must recover at least 80% of WAN A's ordinary tunnel throughput. A separate 6 Mbps origin cap measures the effect of limited upstream capacity.

The lab verifies IPv4 and IPv6 UDP echo. It tests each WAN dropping during a single HTTPS transfer, standby taking over for the primary WAN, and a new request timing out with both uplinks unavailable. Two recovery cases cut both links while a download is in progress. The report records a three-second pause with zero WAN receive bytes, the path restored, and how much data it carried after recovery. The original request must finish with the expected file hash. IPv4 recovers over WAN B and IPv6 over WAN A.

## Windows adapter bridge

The Windows bridge provides one UDP transport socket per selected Windows adapter. It binds each socket to the adapter's IPv4 address, sets and verifies the Winsock outgoing interface index, and forwards the existing tunnel's datagrams to a fixed relay. It records the bound source and index plus the bytes and datagrams sent in each direction. A missing adapter or ambiguous source is left offline. The bridge checks for address changes and rebinds to the same adapter ID when it becomes usable. [Winsock IPv4 socket options](https://learn.microsoft.com/en-us/windows/win32/winsock/ipproto-ip-socket-options)

Run the local bridge check on Windows with PowerShell 7.4+, Node.js and a WSL 2 Ubuntu distro in NAT mode. The test uses Windows loopback and the WSL virtual Ethernet adapter. It verifies both interface bindings, forwards datagrams through the Windows and WSL implementations, checks that traffic from an unexpected peer is rejected, and exercises a relay pause and recovery. It saves JSON evidence under `work/systemwide-lab/`.

```powershell
& ./systemwide/windows/uplink_bridge.ps1 -ListAdapters
node ./systemwide/windows/tests/uplink-bridge.mjs (Get-Command pwsh).Source Ubuntu
```

For WSL NAT integration, run one `systemwide/gateway/uplink_path.py --config <path.json>` process per intended uplink. The WSL host socket accepts a Windows-initiated registration on that path. The other socket opens in the configured uplink namespace and exchanges datagrams with the tunnel gateway. The matching Windows process uses `systemwide/windows/uplink_bridge.ps1 -Configuration <paths.json>`. Use a different port and random 32-byte hexadecimal token per path. If the WSL virtual network is recreated, resolve its current IP addresses before restarting the companion and bridge.

| Windows path field | Companion field or value |
| --- | --- |
| `name` | A unique path label for logs |
| `adapterId` | The selected Windows adapter ID from `-ListAdapters` |
| `gatewayListen` | The Windows WSL NAT address with a unique port. Set `windowsAddress` in the companion config to the IP portion. |
| `gatewayPeer` | The WSL host IPv4 address and port from `windowsListen` in the companion config |
| `gatewayToken` | The same secret as `token` in the companion config |
| `relay` | The remote tunnel listener as an IPv4 address and port |

In the companion config, `namespace` selects a network namespace under `/run/netns`. `gatewayListen` is the local endpoint in that namespace and `gatewayPeer` is the tunnel gateway's bound UDP endpoint. The adapter bridge carries the tunnel's existing packets.

## End-to-end Windows HTTPS test

From the project directory in PowerShell, first fetch the pinned Glorytun release using the local lab instructions. Confirm that `node.exe`, `pwsh.exe`, and `curl.exe` are available in the WSL Ubuntu shell, then run:

```powershell
wsl.exe -d Ubuntu -u root -- unshare --mount --propagation private -- `
  python3 -B -m systemwide.lab.windows_lab `
  --glorytun work/systemwide-tools/glorytun-0.3.1 `
  --report work/systemwide-lab/windows-integrated.json
```

Windows `curl.exe` opens an HTTPS connection to the test entry point on WSL's private NAT address. That entry point forwards the TLS stream into the isolated gateway, which sends the traffic through Glorytun and both Windows adapter sockets. Windows validates the origin certificate with a temporary trust file supplied to the client. The comparison uses the same Windows HTTPS client and file for the direct 12 Mbps baseline, each single tunnel path, and both paths together.

The JSON shows payload goodput, the origin's request and source address, file hashes, and byte and datagram counts for each Windows socket. The lab checks both link failures and recovery, an outage on both links, and IPv4 and IPv6 UDP inside the tunnel. WAN A uses Windows loopback and WAN B uses the WSL virtual Ethernet adapter. Both are rate-limited simulations. The Windows default route is outside this test.

## Routed local test

Use the routed test to exercise IP forwarding without the HTTPS entry point. It uses two Linux kernel WireGuard peers in WSL, then sends their traffic over the same Glorytun tunnel and Windows adapter bridge. The simulated app namespace installs WireGuard routes for the two test origin addresses. The origin can see the routed client's tunnel addresses, and the report records the WireGuard handshake and transfer counters. The Windows WireGuard adapter and Windows app routing are still separate deployment steps.

Use a WSL kernel with WireGuard support and `wg` on the WSL path. The runner can also use an Ubuntu `wireguard-tools` package extracted into `work/systemwide-tools/wireguard`. From PowerShell, run:

```powershell
wsl.exe -d Ubuntu -u root -- unshare --mount --propagation private -- `
  python3 -B -m systemwide.lab.routed_lab `
  --glorytun work/systemwide-tools/glorytun-0.3.1 `
  --report work/systemwide-lab/routed-ingress.json --trials 1
```

## Native Windows split-tunnel pilot

The pilot builds a temporary WireGuard profile for `198.18.4.2/32` and `2001:db8:4::2/128`. Windows uses its routing table for HTTPS and UDP to those addresses. WireGuard carries the packets to the WSL gateway, which sends them through the same Glorytun and Windows adapter bridge used in the earlier tests. The runner checks route selection, the Windows default routes, the origin's observed source addresses, and the file checksum. It stops the test service and verifies that its routes are removed. [WireGuard Windows service and routing documentation](https://git.zx2c4.com/wireguard-windows/about/docs/enterprise.md)

The native pilot requires an elevated PowerShell session with WireGuard for Windows installed. The elevated WSL session must also be able to find `pwsh.exe`, `node.exe`, and `curl.exe`. On this x64 machine a signed installer is staged in `work/systemwide-tools/wireguard-amd64-1.1.1.msi`. [Official WireGuard installers](https://download.wireguard.com/windows-client/)

```powershell
& ./systemwide/windows/routed_peer.ps1 -Preflight
wsl.exe -d Ubuntu -u root -- unshare --mount --propagation private -- `
  python3 -B -m systemwide.lab.windows_pilot `
  --glorytun work/systemwide-tools/glorytun-0.3.1 `
  --report work/systemwide-lab/windows-pilot-native.json --trials 1
```

Add `--emulate` and use a different report filename to validate the same generated profile with a Linux WireGuard client. That run uses the Windows profile validator, the private WSL NAT endpoint, and the full bonding tunnel. It leaves the Windows service and routing table untouched. Temporary private keys are kept out of the JSON report.

## Linux relay egress

The relay command terminates Glorytun and translates the configured Windows tunnel addresses to the relay's outbound IPv4 and IPv6 addresses. The relay checks that both IP families can use the requested egress interface. Its firewall admits new forwarded traffic from the two configured client addresses, accepts return traffic tracked for those connections, and blocks tunnel access to services on the relay host. The default policy excludes private and reserved destinations. `egressIPv4Cidr` and `egressIPv6Cidr` can restrict either family to one specific destination network, as in the isolated test. [nftables NAT and filtering](https://netfilter.org/projects/nftables/manpage.html)

Run the following in the relay checkout using local values for its listening address, external interface and matching gateway and client addresses. The relay needs Linux forwarding for both families, `ip`, `nft`, a Glorytun executable, and an inbound UDP rule for the relay port on the server or provider firewall. Provision the shared key file with mode `0600` and keep it outside Git.

```json
{
  "tunnelInterface": "fdbt-relay",
  "egressInterface": "ens3",
  "listenAddress": "192.0.2.10",
  "listenPort": 65003,
  "keyFile": "/etc/fdbt/relay.key",
  "tunnelIPv4": "10.77.0.2/30",
  "gatewayIPv4": "10.77.0.1",
  "clientIPv4": "10.77.1.2",
  "tunnelIPv6": "fd77:1::2/64",
  "gatewayIPv6": "fd77:1::1",
  "clientIPv6": "fd77:2::2"
}
```

```bash
sudo python3 -B -m systemwide.gateway.relay \
  --config /etc/fdbt/relay.json --glorytun /usr/local/bin/glorytun
```

The isolated relay test verifies the origin sees the relay egress addresses, checks IPv4 and IPv6 packet counters, and tests that unknown client addresses, disallowed destinations and connections to the relay itself are blocked. Shutdown removes the relay's dedicated firewall table and tunnel. [Linux forwarding settings](https://www.kernel.org/doc/Documentation/networking/ip-sysctl.rst)

```powershell
wsl.exe -d Ubuntu -u root -- unshare --mount --propagation private -- `
  python3 -B -m systemwide.lab.relay_lab `
  --glorytun work/systemwide-tools/glorytun-0.3.1 `
  --report work/systemwide-lab/relay-egress.json --trials 1
```

## Windows Internet gateway

The gateway starts WireGuard inside WSL and creates a separate Glorytun path for each Windows adapter. Use the shared Glorytun key and the same client and tunnel addresses as the Linux relay. Find both adapter IDs with `systemwide/windows/uplink_bridge.ps1 -ListAdapters`. Enter each link's measured upload and download capacity in Mbps. The launcher sets its rate a little below that capacity so the uplink can drain queued packets.

```json
{
  "relayAddress": "192.0.2.10",
  "relayPort": 65003,
  "keyFile": "/home/operator/fdbt/relay.key",
  "gatewayIPv4": "10.77.0.1/30",
  "relayIPv4": "10.77.0.2",
  "clientIPv4": "10.77.1.2",
  "ingressIPv4": "10.77.1.1",
  "gatewayIPv6": "fd77:1::1/64",
  "relayIPv6": "fd77:1::2",
  "clientIPv6": "fd77:2::2",
  "ingressIPv6": "fd77:2::1",
  "dnsIPv4": "1.1.1.1",
  "dnsIPv6": "2606:4700:4700::1111",
  "paths": [
    {"adapterId": "00000000-0000-0000-0000-000000000001", "txMbps": 12, "rxMbps": 30},
    {"adapterId": "00000000-0000-0000-0000-000000000002", "txMbps": 8, "rxMbps": 20}
  ]
}
```

From the project directory in Windows PowerShell 7.4 or newer, run the installation check to list adapters with an active IPv4 address and confirm WireGuard and WSL are available. A virtual adapter in the list does not establish a second Internet connection. The launcher passes the location of the current PowerShell executable to WSL, including paths with spaces. [Sharing environment variables between Windows and WSL](https://learn.microsoft.com/en-us/windows/wsl/filesystems#share-environment-variables-between-windows-and-wsl-with-wslenv)

```powershell
./systemwide/windows/gateway.ps1
```

Replace the sample relay address and adapter IDs with your own values in `work/gateway.json`. Keep the key in the Linux filesystem with mode `0600`. Validate the configured adapter IDs, key, and WSL link before connecting.

```powershell
./systemwide/windows/gateway.ps1 -Configuration work/gateway.json
```

From an elevated Windows PowerShell 7 session, add `-Connect` to start Internet routing. The gateway waits for both uplinks to reach the relay before enabling Windows routes. It uses four WireGuard half-default routes and a relay-address exception on each uplink, so the Windows bridge can keep sending to the relay. The private WSL endpoint and the local networks covered by more-specific routes stay directly reachable. The controller verifies the DNS resolver routes and removes the temporary tunnel and the relay routes it created on shutdown. [WireGuard for Windows routing](https://git.zx2c4.com/wireguard-windows/about/docs/netquirk.md)

The WSL gateway routes Windows packets to Glorytun using a separate routing table. That table has an unreachable route if Glorytun's tunnel device disappears, which keeps application packets off the upstream control path. The Windows Internet routes are session-scoped. Windows resumes its normal routing after the session and its temporary routes are removed.

During a session, the Windows controller checks the two adapter IDs for disconnects, interface-index changes and new IPv4 gateways. It refreshes the relay routes it owns and leaves pre-existing routes in place. A returning adapter can rejoin the tunnel while the other uplink stays active. Route changes are recorded in `windows.log`. [Windows ActiveStore route behavior](https://learn.microsoft.com/en-us/powershell/module/nettcpip/new-netroute)

When both paths are healthy, the gateway checks their measured round-trip times once a second. It puts the higher-latency path on standby after three consecutive samples at least 50 ms apart if that path's configured download capacity is also lower or equal. The standby path can carry traffic if the primary fails. It rejoins bonding after five samples with a gap of 20 ms or less, or once it consistently has the lower latency. `uplinks.log` records path state changes, round-trip times and standby decisions. [Glorytun multipath and failover](https://github.com/angt/glorytun/tree/v0.3.1#readme)

The local gateway test exercises the four-prefix profile with a Linux WireGuard peer. It uses two simulated Windows adapter paths and the same relay. It checks that a packet for the relay's address still uses the application tunnel inside WSL, then removes the tunnel and checks that the packet is unreachable. Windows' Internet routes are not changed by this test.

```powershell
wsl.exe -d Ubuntu -u root -- unshare --mount --propagation private -- `
  python3 -B -m systemwide.lab.gateway_lab `
  --glorytun work/systemwide-tools/glorytun-0.3.1 `
  --report work/systemwide-lab/gateway-routing.json --trials 1
```

## Windows verification

The local lab uses simulated WANs. A Windows test needs two independent uplinks and a reachable relay with enough capacity for their combined rate. A Linux gateway running Glorytun, or an OpenMPTCProuter gateway, can terminate the two uplinks and present a single default route to Windows. Verify that the gateway can reach the relay separately over each physical uplink before changing the Windows default route. The comparative Windows test should use this laptop and a second laptop on the same primary Wi-Fi. [OpenMPTCProuter](https://github.com/Ysurac/openmptcprouter)

| Check | Evidence to collect |
| --- | --- |
| Browser | Fetch the same large, uncached object in both configurations. Record wall-clock time, bytes, and WAN counters. Include HTTP/3 if negotiated. |
| Telegram | Download the same file to a fresh destination with the same app version. Record transfer time, verify that Telegram fetched the file over the network, and compare with the second laptop. |
| Microsoft Store | Start the same Microsoft Store package under comparable cache conditions. Measure the download interval and collect `Get-DeliveryOptimizationStatus` to separate HTTP and peer bytes from installation time. |
| Both uplinks contributing | Compare A, B, and bonded on this laptop, then compare bonded against the second laptop on A. Record both WANs' RX/TX and relay logs for each transfer. Alternate run order and use at least three comparable trials. |
| Link disruption | Unplug or disconnect each uplink during an active transfer, observe app progress and any reconnect, then restore it and confirm the path rejoins. Test both uplinks down and recovery. |
| Routing and overhead | Verify IPv4 and IPv6 exit routing, DNS and UDP transport, and MTU on the selected gateway. Test VPN coexistence, high RTT, and packet loss with the real links. |

Use recorded goodput to judge the gain. If both uplinks share the same upstream bottleneck or the origin, relay, or app caps the transfer, the extra link may add little throughput. The 6 Mbps local run tests that limitation under a controlled origin cap. Microsoft documents the available [Delivery Optimization monitoring](https://learn.microsoft.com/en-us/windows/deployment/do/waas-delivery-optimization-monitor).

### Record and compare app downloads

Use a separate manifest for each app and payload. The primary network field is the network profile name reported by `Get-NetConnectionProfile` for the shared Wi-Fi. Browser and Telegram captures use the same expected payload size and SHA-256 in all three modes of a round. A later round may use a different payload in the same series. Use an uncached source that delivers the file as-is, and save each copy to a fresh path.

```json
{
  "series": "browser-day1",
  "application": "browser",
  "primaryNetwork": "Example Wi-Fi",
  "payloadBytes": 67108864,
  "sha256": "d3befc83807948d148f7ac4cbaf5df8c8dc9b39703e1a7573e039c3fb668f819d"
}
```

Use `single` and `bonded` on this laptop and `reference` on the other laptop. The bonded run also needs `-GatewayLogDirectory` pointing to the current gateway session's `bridge.log` and `windows.log`. Begin the app download when the recorder displays `Recording`. The recorder timestamps completion when it sees the final file at the expected length, then verifies its hash outside the measurement window. The adapter counters measure all traffic on the nominated interfaces. Run only one benchmark download at a time and keep unrelated traffic quiet during each measurement.

```powershell
& ./systemwide/windows/record_transfer.ps1 -Manifest work/browser.json -Mode single -Round 1 `
  -PrimaryAdapter Wi-Fi -OutputDirectory work/app-runs/browser-01-single `
  -DownloadPath work/app-runs/browser-01-single.bin
```

For the Store, use `application` set to `store`, the exact `packageVersion`, the expected total `payloadBytes`, and `storeFileIds` identifying the package content in Delivery Optimization. Run the same command without `-DownloadPath`. The recorder samples those jobs until their downloads complete and saves source byte counts without storing download URLs. An existing cache, a resumed job, a Windows Update caller, or bytes from peers or a cache server excludes the capture from the HTTP comparison. The comparison measures the download interval and omits installation time. Use `Get-DeliveryOptimizationStatus | Select-Object FileId,PredefinedCallerApplication,Status,FileSize` to inspect candidate jobs before assembling a paired series. [Microsoft Delivery Optimization counters](https://learn.microsoft.com/en-us/windows/deployment/do/waas-delivery-optimization-monitor)

Copy the reference machine's capture directories into `work/app-runs/`. The offline comparator checks content identity, machine and network pairing, route stability, and overlapping material activity on the two bonded uplinks. It requires three matched rounds by default and tests for a 20% median paired gain against both baselines. It reports fixture captures and rejected runs separately. Bridge bytes are encrypted tunnel bytes and include protocol overhead.

```powershell
$captures = @(Get-ChildItem work/app-runs -Directory | ForEach-Object { "work/app-runs/$($_.Name)" })
wsl.exe -d Ubuntu -- python3 -B systemwide/windows/compare_app_transfers.py @captures `
  --report work/app-comparison.json
```
