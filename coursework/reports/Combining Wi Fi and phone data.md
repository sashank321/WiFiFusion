# Try Speedify first, keep your proxy

**Try Speedify Pair & Share first.** It is the only ready-made option found that is documented to link a phone and a laptop over the same Wi-Fi, with no cable, and is designed to speed up a single ordinary download in any app. Your phone proxy plus range-splitting downloader can already use the full speed of both links, so no other combining method raises the ceiling. New options can only cover more apps, or make setup easier. Speedify's free tier is 5 GB a month, enough for a test but not for regular use, and no independent speed test of Pair & Share was found. If it fails or costs too much, the best free addition is **mihomo**, which would spread other programs' connections over home Wi-Fi and your existing phone proxy. Mobile speed matters more than the tool: at 25 Mbps home speed, 1 Mbps of mobile data can add at most 4%, while 15 Mbps can add up to 60%. If the real goal is simply faster downloads, compare the price of a faster home plan before buying any hardware.

Nothing new was installed or tested for this report. The labels carried over from the research notes are:

| Label | Meaning |
|---|---|
| **Documented** | Stated in official documentation, source code or a standard |
| **Measured** | A test result from a named source, or from you |
| **Vendor claim** | Stated by a company selling the product |
| **User report** | A forum or blog post |
| **Search summary** | Only a search extract was seen, not the page itself |
| **Inferred** | Reasoning or arithmetic, not tested |

## Your proxy already reaches the ceiling

There are two kinds of combining. **Connection balancing** sends each whole connection down one path, so it helps only when a program opens several connections. **Bonding** splits one connection across both paths, but needs a relay server on the internet to put the pieces back together.

Your downloader is a third case. It cuts one file into ranges itself, so it speeds up one file without a relay, but only for downloads you start in it. In your simulation at 25 + 15 Mbps it took 9.1 s instead of 13.5 s, which is 1.48 times faster against a theoretical best of 1.6 times. The real gain is still unmeasured.

The table shows the best possible result for any method (**inferred**, by arithmetic, with no overhead).

| Mobile speed added to 25 Mbps | Best total | Speed gain | Time for a 1 GB file |
|---|---|---|---|
| None | 25 Mbps | - | 5 min 20 s |
| 1 Mbps | 26 Mbps | 4% | 5 min 8 s |
| 5 Mbps | 30 Mbps | 20% | 4 min 27 s |
| 15 Mbps | 40 Mbps | 60% | 3 min 20 s |

Studies support caution. **Measured:** a 2017 study of phones using Wi-Fi and mobile data together found that it mainly helped when the two links were similar, and could hurt data-heavy apps when they were not ([Saha et al.](https://cse.buffalo.edu/faculty/dimitrio/publications/mobiwac17.pdf)). A sensible rule is to skip combining when mobile data is below about 5 Mbps (**inferred**, not a published threshold).

## Only Speedify and a relay add something new for single downloads

| Rank | Option | One file, or many connections? | Against your proxy | Cost |
|---|---|---|---|---|
| 1 | Speedify Pair & Share | One file, in any app | **Beats it on coverage**; speed unproven | Free to 5 GB/month, then $14.99/month or $89.99/year |
| 2 | mihomo + your phone proxy | Many connections only | **Beats it on coverage**; same ceiling, and weaker on uneven links | Free |
| 3 | Nano USB Wi-Fi adapter + phone hotspot | Many connections, or one file with a splitting downloader | **Only matches it** | About ₹1,300-1,800 |
| 4 | Router on channel 157 + Wi-Fi Direct | Same as above | **At best matches it**; may repair your slower method | Free |
| 5 | net-merge + a proxy app on the phone | Many connections, or one file with a splitting downloader | **Only matches it**, with more to go wrong | Free |
| 6 | Travel router joined to the phone hotspot | Many connections, or one file with a splitting downloader | **Only matches it** on speed; covers every device | About ₹8,400 on one old listing |
| 7 | Your own relay server | One file, in any app | **Could beat it on coverage**, but is a development project | Free to about €6/month |

The ranking is **inferred** from cost, effort and evidence.

### 1. Speedify Pair & Share

**Documented:** both devices run Speedify on the same Wi-Fi, and the laptop then uses the phone's mobile link as if it were built in ([Speedify](https://support.speedify.com/article/895-what-is-pair-share)). All traffic passes through a Speedify server, so a distant server lowers speed ([Speedify](https://speedify.com/?p=38354)). **Vendor claim:** the free tier is 5 GB a month and needs no card ([Speedify](https://speedify.com/blog/news/introducing-free-tier/)). That lasts about 17 minutes at 40 Mbps (**inferred**).

Two settings can spoil the test. **Documented:** sharing is limited to **10 Mbps per device by default**, so raise the "Per-Device Speed Limit" ([Speedify](https://support.speedify.com/article/901-settings-pair-share)). **Measured:** in a test using Ethernet and a USB-tethered phone, not Pair & Share, the default settings gave 214.90 Mbps against 328.84 Mbps for the phone alone. Making the faster link "Primary" raised it to 424.88 Mbps ([Gizmodo](https://gizmodo.com/best-vpn/speedify)). In your case the faster link is normally home Wi-Fi.

Speedify itself says that links with very different speeds give little or no benefit ([Speedify](https://speedify.com/?p=38354)). It also counts shared data as hotspot data, so your mobile plan must allow tethering ([Speedify](https://support.speedify.com/article/912-pair-share-hotspot-tethering-data-cellular-data)).

### 2. mihomo with your existing phone proxy

mihomo is a free traffic-routing program for Windows. **Documented:** it can capture system traffic ([TUN docs](https://github.com/MetaCubeX/Meta-Docs/blob/main/docs/config/inbound/tun.en.md)) and send it to a SOCKS5 proxy ([SOCKS docs](https://github.com/MetaCubeX/Meta-Docs/blob/main/docs/config/proxies/socks.en.md)). Its `round-robin` mode spreads connections across paths, while `consistent-hashing` keeps each site on one path ([load-balance docs](https://wiki.metacubex.one/en/config/proxy-groups/load-balance/)). Choose `round-robin` explicitly.

This could extend your proxy to programs that open many connections, such as Steam or a download manager. It would not speed up a normal single-connection browser download.

Its weakness is uneven links. **Documented:** round-robin has no speed weighting ([source code](https://github.com/MetaCubeX/mihomo/blob/Alpha/adapter/outboundgroup/loadbalance.go)). If a file is cut into two equal halves and the phone drops to 1 Mbps, the whole download runs at an effective 2 Mbps (**inferred**). Use it only with programs that hand out many small parts. Send everything else directly over home Wi-Fi, because **user reports** say some sites log people out when their public address changes ([Netgate forum, search summary](https://forum.netgate.com/post/99693)).

### 3. A nano USB Wi-Fi adapter

This is the hardware fallback. The laptop's own card stays on home Wi-Fi, and the small adapter joins the phone's hotspot. The TP-Link Archer TX10UB Nano was seen at ₹1,314-1,399 ([PrimeABGB](https://www.primeabgb.com/online-price-reviews-india/tplink-archer-tx10ub-nano-ax900-nano-wi-fi-6-bluetooth-5-3-usb-adapter/), [Smartprix](https://www.smartprix.com/usb_wireless_adapters/tp_link-brand/price-below_3000); **search summary**).

It gives Windows a second network connection, so ready-made tools could replace your proxy app. HypoMux balances connections across adapters ([README](https://github.com/Hypostasis-Cat/HypoMux)), and aria2 has an option to split requests across them ([manual](https://github.com/aria2/aria2/blob/master/doc/manual-src/en/aria2c.rst)). Both are **documented**.

Turn the phone's own Wi-Fi off in this setup. **Documented:** standard Android shares its default network and considers mobile data only when that default is unusable or is itself mobile ([Android source](https://android.googlesource.com/platform/packages/modules/Connectivity/+/refs/heads/main/Tethering/src/com/android/networkstack/tethering/UpstreamNetworkMonitor.java)). Otherwise the hotspot would probably pass on your home Wi-Fi. Windows may also resist holding two connections, so connect both by hand ([Microsoft](https://learn.microsoft.com/en-us/windows-hardware/drivers/mobilebroadband/understanding-and-configuring-windows-connection-manager), written for Windows 8 to 10).

### 4. Moving the router to channel 157

This is a repair for Wi-Fi Direct. The notes record your router on channel 44 and the Wi-Fi Direct link on 157, so one radio keeps switching between them. **Measured:** in a study of Apple's similar peer-to-peer link, using two channels cost about 13% of total speed, while sharing one channel cost no clear amount ([Stute et al.](https://arxiv.org/pdf/1808.03156)). Your own loss was 14%.

Setting the router's primary channel to exactly 157 is free and reversible. The laptop could still pick a different channel, so check afterwards. Success would only bring Wi-Fi Direct level with the proxy, which already uses one Wi-Fi link on one channel.

### 5 to 7. More work for little extra

**net-merge** is a new open-source Android app that needs no root. **Documented:** it spreads whole connections over Wi-Fi and mobile data, but does not speed up a single connection ([net-merge](https://github.com/net-merge/android)). Chaining it to a proxy app for the laptop is untested (**inferred**).

A **travel router** could take the home line by a short Ethernet lead and join the phone hotspot wirelessly, leaving the laptop cable-free. **Documented:** GL.iNet models balance new connections by a set ratio ([GL.iNet](https://docs.gl-inet.com/router/en/4/interface_guide/multi-wan/)). The one Indian price found was ₹6,990 plus ₹1,452.99 shipping ([Fruugo](https://www.fruugoindia.com/glinet-gl-sft1200-opal-secure-travel-wifi-ac1200-dual-band-gigabit-ethernet-wireless-internet-router/p-404563299-858552298), **search summary**).

A **relay server** of your own is the only other route to faster single connections in every app. OpenMPTCProuter is built from router images and mentions no Windows client ([README](https://github.com/Ysurac/openmptcprouter)). No free, ready-made Windows client that bonds through a phone proxy was found.

## Five ideas you can cross off

| Idea | Why not |
|---|---|
| Samsung Download Booster | **Documented** for the Galaxy S5, where it did not support HTTPS ([Samsung](https://www.samsung.com/nz/support/mobile-devices/galaxy-s5-download-booster-cannot-work/)). No evidence was found of it in current One UI. |
| Joining two Wi-Fi networks on the built-in card | The driver must declare support ([Microsoft](https://learn.microsoft.com/en-us/windows-hardware/drivers/netcx/dual-sta-connectivity)). A read-only check in the notes shows that yours declares none. |
| Wi-Fi 7 multi-link | It joins one access point over several channels, not two networks ([Microsoft](https://learn.microsoft.com/en-us/windows-hardware/drivers/netcx/wificx-wi-fi-7)). |
| Bluetooth tethering | It works, but old reports show roughly 0.5-1.7 Mbps ([Apple forum](https://discussions.apple.com/thread/4472186), [MacRumors](https://forums.macrumors.com/threads/hotspot-on-ip5-connecting-to-ipad-bt-vs-wifi.1525372); **search summary**). |
| Tailscale on the phone | Its Android code prefers non-metered networks, so it would normally choose home Wi-Fi ([source code](https://github.com/tailscale/tailscale-android/blob/main/android/src/main/java/com/tailscale/ipn/NetworkChangeCallback.kt)). |

## A faster plan could beat every option

This is not combining, but it is the fair comparison. Airtel lists **up to 40 Mbps at ₹499** and **up to 100 Mbps at ₹799** a month before tax ([Airtel](https://www.airtel.in/wifi-plans), **documented**). With 18% GST that is about ₹589 and ₹943.

The 40 Mbps tier equals your best combined case of 25 + 15 Mbps. The 100 Mbps tier is well above it. Either would speed up every download, including single files, with no phone involved. The real cost is only the difference from your present bill, so ask your current provider first. Availability at your address was not checked.

## Test in this order

1. **Find a time with usable mobile data.** Test near a window, late at night or early in the morning. Wait for at least 5 Mbps, and ideally 8 Mbps or more.
2. **Measure your proxy method first.** Alternate Wi-Fi-only and combined downloads of the same file, five pairs in one sitting. Without this there is no baseline to beat.
3. **Test Speedify in the same session.** Raise the 10 Mbps limit, set home Wi-Fi as Primary, and choose the nearest server. Time an ordinary browser download with and without the phone, and also with Speedify off. Use files of about 200 MB so that the runs fit within 5 GB.
4. **Try mihomo** if Speedify shows no gain or the price is too high. Limit it to one multi-connection program.
5. **Buy the USB adapter only if** the proxy proves unreliable in daily use. It will not make weak mobile data faster.

## What is still unverified

**Your own setup**
- The real speed gain of your proxy method.
- Whether your mobile plan allows hotspot use, and how much data it includes.
- Your home provider, present bill and available upgrades.

**Speedify**
- Whether Pair & Share is included in the free tier. No page read confirms or excludes it.
- Its speed between an Android phone and a Windows laptop on the same Wi-Fi.
- Indian pricing, and whether data on both paths counts towards the 5 GB.

**mihomo**
- Whether direct home Wi-Fi and a phone proxy work together in one balancing group. The documentation suggests so, but no example or test was found.

**Hardware and Wi-Fi**
- Whether the USB adapter's driver installs cleanly, and whether Windows 11 keeps both Wi-Fi connections up.
- Whether aria2's multiple-interface option works reliably on Windows.
- Current hardware prices. Most came from undated search extracts.
- Which channel the laptop would choose after the router moves to 157.

**Phone**
- Which network the S25 Ultra's hotspot really shares on its current software. Samsung may differ from standard Android.
- Whether net-merge works on this phone, alone or chained to a proxy app.

## Conclusion

The bottleneck has moved. Your earlier tests were about getting two links to work together, and the proxy solved that without a second radio. What remains is weak mobile signal, which no software here can fix, and coverage of ordinary apps, which only a relay-based tool like Speedify handles for single downloads.

That makes your own downloader more valuable than it looks. No mainstream download manager was confirmed to split one file between a direct path and a proxy, and handing out small pieces on demand suits a mobile link that swings between 1 and 15 Mbps. If the baseline test passes, improving that tool is a better project than replacing it.
