# Build the three-access-point WLAN in Packet Tracer

This is Stage 5 of the [roadmap](ROADMAP.md): three access points on channels 1, 6 and 11, joined by a switch, with wireless clients that can all reach each other.

Device and setting names come from the help files of Packet Tracer 9.0.1. The steps have not been run through from start to finish yet, so if a label on your screen differs, trust the screen and note the difference.

## What you will build

```text
                    Server0  192.168.10.10
                       |
                    Switch0  192.168.10.2
              /        |         \
          AP-1        AP-2        AP-3
       channel 1    channel 6   channel 11
           )           )           )
        Laptop1     Laptop2     Laptop3
         .21          .22          .23
```

## Settings to use

| Device | Model | Name | Address |
| --- | --- | --- | --- |
| Switch | 2960-24TT | Switch0 | 192.168.10.2 |
| Server | Server-PT | Server0 | 192.168.10.10 |
| Access points | AccessPoint-PT (three) | AP-1, AP-2, AP-3 | None. This model works like a repeater and has no address to set |
| Laptops | Laptop-PT (three) | Laptop1, Laptop2, Laptop3 | 192.168.10.21, .22, .23 |

Every address uses the subnet mask `255.255.255.0`. No default gateway is needed, because there is no router.

| Access point | SSID | Channel | Switch port |
| --- | --- | --- | --- |
| AP-1 | CNN-AP1 | 1 | FastEthernet0/1 |
| AP-2 | CNN-AP2 | 6 | FastEthernet0/2 |
| AP-3 | CNN-AP3 | 11 | FastEthernet0/3 |

Security on all three: **WPA2-PSK**, encryption **AES**, pass phrase `cnn-lab-2026`. This is only for the simulation, so don't use a real password.

The names are different on purpose, so it is clear which access point each laptop joined. A real building would normally use one name everywhere, so that devices can move between access points.

## Step 1: Place the devices

1. Open Packet Tracer and save the empty file as `three-ap-wlan.pkt`.
2. Add the switch, the server, three **AccessPoint-PT** and three **Laptop-PT**.
3. Click each device, open **Config**, and set its display name from the table above.
4. Keep the access points well apart, with each laptop next to its own access point. Don't add a fourth: Packet Tracer's help says connections become unpredictable beyond 3 access points and 10 wireless devices in one coverage area.

## Step 2: Connect the cables

Use **Copper Straight-Through** cables:

| From | To |
| --- | --- |
| Server0 FastEthernet0 | Switch0 FastEthernet0/24 |
| AP-1 Port 0 | Switch0 FastEthernet0/1 |
| AP-2 Port 0 | Switch0 FastEthernet0/2 |
| AP-3 Port 0 | Switch0 FastEthernet0/3 |

The switch lights start orange and turn green after about 30 seconds. That is spanning tree checking for loops.

## Step 3: Set up the access points

For each access point:

1. Open **Config** and choose the wireless port, usually **Port 1**.
2. Check that **Port Status** is **On**.
3. Set the **SSID** and **channel** from the table.
4. Set authentication to **WPA2-PSK**, enter the pass phrase, and choose **AES**.

If you see a channel width setting, choose 20 MHz. If there isn't one, write "not available in this model" in the results table.

## Step 4: Give the laptops Wi-Fi

A Laptop-PT starts with a wired network module. For each laptop:

1. Open the **Physical** tab.
2. Click the **power button** on the picture to turn the laptop off. Modules can't be changed while it is on.
3. Drag the wired module out of its slot and back to the module list.
4. Drag **WPC300N** into the empty slot.
5. Click the power button to turn the laptop on again.

## Step 5: Join each laptop to its access point

For each laptop:

1. Open **Config**, then **Wireless0**.
2. Enter the SSID of its own access point: Laptop1 uses CNN-AP1, and so on.
3. Choose **WPA2-PSK**, enter the same pass phrase, and choose **AES**.
4. Open **Desktop**, then **IP Configuration**. Choose **Static** and enter the address and mask.

Dotted lines should appear between each laptop and its access point.

## Step 6: Set up the server and switch

**Server0:** open **Desktop**, then **IP Configuration**, and enter `192.168.10.10` with mask `255.255.255.0`.

**Switch0:** open the **CLI** tab, press Enter, and type:

```text
enable
configure terminal
hostname Switch0
interface vlan 1
ip address 192.168.10.2 255.255.255.0
no shutdown
exit
interface fastEthernet 0/1
description AP-1 channel 1
interface fastEthernet 0/2
description AP-2 channel 6
interface fastEthernet 0/3
description AP-3 channel 11
end
copy running-config startup-config
```

Press Enter when it asks for the destination filename.

## Step 7: Test it

On each laptop, open **Desktop**, then **Command Prompt**.

| From | Command | What it shows |
| --- | --- | --- |
| Laptop1 | `ping 192.168.10.10` | Wi-Fi to the wired server |
| Laptop1 | `ping 192.168.10.22` | AP-1 to AP-2 through the switch |
| Laptop2 | `ping 192.168.10.23` | AP-2 to AP-3 through the switch |
| Laptop3 | `ping 192.168.10.21` | AP-3 to AP-1 through the switch |

Success is four replies. The first ping may lose a packet or two while ARP finds the other device, so run it again before worrying.

Straight after the pings, run these on the switch:

```text
show mac address-table
show interfaces status
```

The laptops' hardware addresses should appear on ports 1, 2 and 3. That shows each one is connected through a different access point.

**Also show a failure.** Change one letter of the pass phrase on Laptop3. It should lose its connection and its ping should fail. Put the right pass phrase back and test again. This shows that the security setting works.

## Step 8: Save the evidence

Save the project as `packet_tracer/three-ap-wlan.pkt`, and these screenshots in `reports/packet-tracer/`:

- [ ] The whole network, with green links and dotted wireless lines
- [ ] The wireless settings of AP-1, AP-2 and AP-3, showing the channel
- [ ] The wireless settings of one laptop
- [ ] Successful pings from all three laptops
- [ ] `show mac address-table` on the switch
- [ ] The failed connection with the wrong pass phrase

Then fill this in with what you actually saw:

| Check | Expected | Seen |
| --- | --- | --- |
| Packet Tracer version | 9.0.1 | |
| Channel width setting | 20 MHz, or not available | |
| Laptop1 joined | CNN-AP1 | |
| Laptop2 joined | CNN-AP2 | |
| Laptop3 joined | CNN-AP3 | |
| Laptop1 to Server0 | Replies | |
| Laptop1 to Laptop2 | Replies | |
| Laptop2 to Laptop3 | Replies | |
| Laptop3 to Laptop1 | Replies | |
| Wrong pass phrase | No connection | |

## If something doesn't work

| Problem | Check |
| --- | --- |
| No dotted line to a laptop | The SSID and pass phrase match exactly, including capitals, and both sides use WPA2-PSK with AES |
| No **Wireless0** on a laptop | WPC300N is fitted and the laptop is switched on |
| Can't remove the module | Turn the laptop off first |
| Laptop joined the wrong access point | Check its SSID, and move it closer to its own access point. Packet Tracer's help says the choice can be somewhat random when access points interfere |
| Dotted line, but pings fail | The address and mask, and that no two devices share an address |
| Orange switch light | Wait 30 seconds |

## What this does and does not show

It shows that three access points can be configured on separate channels, that clients can join them securely, and that they can communicate through a switch.

It does **not** show that channels 1, 6 and 11 make Wi-Fi faster. Use the real measurements for that, and keep the two kinds of evidence separate in the report.

## Questions you may be asked

**Why channels 1, 6 and 11?** Channels in the 2.4 GHz band are 5 MHz apart, but each signal is about 20 MHz wide, so neighbouring channels overlap. These three are far enough apart not to.

**Why not put all three on the same channel?** Nearby access points on one channel have to take turns, so they share the available time.

**What does the switch do?** It joins the access points into one network and learns which hardware address is behind which port.

**Why is there no router or gateway?** Every device is in the same network, 192.168.10.0/24. A router is only needed to reach another network.

**What is the difference between the SSID and the BSSID?** The SSID is the network's name. The BSSID identifies one access point's radio. Several access points can share an SSID, but each has its own BSSID.

**Why WPA2-PSK with AES?** WEP is broken and TKIP is outdated. WPA2 with AES is the strongest choice this access point offers here.
