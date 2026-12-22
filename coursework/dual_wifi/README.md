# Two Wi-Fi networks on one client radio

**Experimental, Linux only.** The simulated radio maintained two WPA2 Personal associations. The laptop's AX211 firmware has not been tested. Windows reported one physical adapter and zero secondary station interfaces. Ubuntu under WSL exposed only eth0 and loopback. Do not run the physical test under WSL.

The Linux [Intel MVM driver](https://github.com/torvalds/linux/blob/master/drivers/net/wireless/intel/iwlwifi/mvm/mac80211.c) advertises one normal station and a separate role that can be a P2P client. A small change to [wpa_supplicant 2.12](https://w1.fi/releases/) keeps a temporary interface named `fdbtaux0` in that second role during a standard WPA2 connection attempt. The first interface remains under the normal system network manager. Some devices or firmware may reject this use of the P2P role.

## What passed

Each Linux 7.0.0-14 guest used mac80211_hwsim with **one client radio** plus two simulated access points in separate network namespaces. QEMU had no external network. Two source-bound HTTP transfers fetched 512 KiB each. The concatenated output matched the source SHA-256. The second interface received a DHCP lease. Its routing rules and interface were removed on exit while the first link stayed associated.

| Test | Channels | Log |
| --- | --- | --- |
| One channel context | 6 and 6 | [Passed](evidence/single_test.txt) |
| Two channel contexts | 6 and 11 | [Passed](evidence/multi_test.txt) |

The second test explicitly gives the simulated radio two channel contexts. Both tests exercised the actual client and the temporary interface script. Neither measures Internet speed or proves the Intel firmware accepts these associations. The simulated guest setup is in [guest-init.sh](evidence/guest-init.sh). To rerun both simulations in the original workspace, from the project directory run `wsl.exe -d Ubuntu --exec bash work/dualsta/lab.sh run`. This uses the local Ubuntu package cache in `work/dualsta/deps`.

## Physical test

Boot Linux directly on the laptop so the kernel owns the radio. The supplied binaries were built for Ubuntu 26.04 x86-64. Extract the archive into a private Linux directory on an executable filesystem. Use two networks you are authorized to access. Start with the same 2.4 GHz channel, separate IPv4 subnets, and a second network with WPA2 Personal, CCMP and DHCP. A failed experiment may briefly interrupt Wi-Fi.

1. Check for `iw`, `iproute2`, `busybox` with udhcpc, libnl-3, libnl-genl-3 and OpenSSL 3. Use `iw dev` to find the primary interface. Check the valid interface combinations in `iw list` for simultaneous managed and P2P-client roles.
2. Join the first network normally. From inside the extracted `dual_wifi` folder run the following, substituting the actual interface and second network name. The password is entered at a hidden prompt.

```sh
chmod +x lease.sh build/fdbt-wpa build/wpa_passphrase
sudo sh connect.sh wlp0s20f3 'Second network'
```

By default the second connection uses the first network's channel. For a known different channel, append the second frequency in MHz, for example `2462` for channel 11. The script supports 2.4 and 5 GHz test frequencies. It creates a temporary client, separate IPv4 routing table 30512 and two policy rules for the new interface and source address. The original default route and DNS stay in place. The session ends after ten minutes or half the DHCP lease, whichever comes first. Press Ctrl+C to end it earlier.

3. While the script is running, use a second terminal to check both associations and test a small download through each path. Replace the primary name below. Each request is limited to 1 MiB. Expect two HTTP 206 results of 1048576 bytes from different local addresses.

```sh
for nic in wlp0s20f3 fdbtaux0; do
  iw dev "$nic" link
  addr=$(ip -o -4 addr show dev "$nic" scope global | awk 'NR==1 {split($4,a,"/"); print a[1]}')
  [ -n "$addr" ] || break
  curl -4 --noproxy '*' --interface "$addr" --range 0-1048575 --max-filesize 1048576 \
    --max-time 30 -fsS -o /dev/null -w "$nic %{local_ip} HTTP %{http_code} %{size_download} bytes\n" \
    https://dl.google.com/android/repository/android-ndk-r27c-windows.zip &
done
wait
```

Inspect `iw dev` to confirm that both interfaces are on the same phy and attached to distinct networks. Inspect `ip -s link` for per-interface byte counts. A shared upstream connection or shared airtime can limit speed. The Windows app cannot use these Linux interfaces while Windows is offline.

## Build from source

On native Ubuntu with build-essential, patch, curl, libnl-3-dev, libnl-genl-3-dev and libssl-dev installed, run `bash build.sh` as an ordinary user. It checks the pinned upstream archive's SHA-256 before applying [the client change](keep-client-mode.patch) and builds into `build/`. No system supplicant, driver or firmware is replaced. See [upstream terms](build/UPSTREAM-README).
