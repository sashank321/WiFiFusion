# Project journey: where it started, what changed, and where it goes next

Last updated: 27 December 2026.

This file explains the whole project in order: what already existed, what was done after that and why, what the tests showed, and what to do next. "Claude" is the AI assistant used from 23 December 2026 onwards.

## In short

- **The goal:** speed up downloads by using home Wi-Fi and a phone's mobile data together, from one laptop, without a cable.
- **What works:** the downloader can use both. The phone joins the same home Wi-Fi and passes part of the download through its mobile data.
- **What is not proven:** that this is faster in real use. Mobile data was too slow on the test evening to find out.
- **What is missing:** of the graded CO4 parts, the Wi-Fi logger, channel advisor, iperf3 measurement tool and prediction script are built. The measurements, the prediction result and the Packet Tracer topology are still to come.

## 1. What was there at the start

This is what the project contained on 23 December 2026, before Claude's first look at it.

| Part | State |
| --- | --- |
| **CO4 WiFiAnalyzer plan** | README, setup guide, experiment protocol, data dictionary, roadmap and empty CSV templates. No collector, model or results |
| **Desktop downloader** | A working Electron app, then also called WiFiAnalyzer and now WiFiFusion, based on the open-source [Plexo](https://github.com/anmolkapil/plexo) (MIT licence). The project's changes covered 43 files: speed-based scheduling, recovery from slow paths, Windows adapter detection, a quick-download form, branding and tests |
| **FDBT prototype** (`downloader/`) | An earlier downloader and dashboard that splits a file over two adapters |
| **Dual-Wi-Fi experiment** (`dual_wifi/`) | Linux only. One simulated radio joined two networks. Never tested on the real Wi-Fi card |
| **System-wide bonding lab** (`systemwide/`) | A gateway and relay prototype for speeding up any app |
| **Earlier benchmarks** | Controlled tests were 15.6% to 73.5% faster. On real Wi-Fi and USB, one run gained 33.5% and another lost 22.8% |
| **Slides** | Two versions of the first review deck |

The files were spread over seven git checkouts, some buried inside temporary folders. The `project/` folder itself was not under version control.

## 2. What was done from there, and why

### Step 1: Understand and tidy the folder

**Why:** it was hard to tell which copy was current.

- Reviewed all seven checkouts. The app's type checks passed.
- Renamed `project/` to `coursework/`, moved the published copy to `WiFiFusion/`, and put old copies in `archive/`. Nothing was deleted. Every move is listed in `archive/moves-2026-12-25.csv` on the original laptop.

### Step 2: Try one Wi-Fi card on two networks

**Why:** the aim was to avoid cables and extra hardware, and rewriting drivers was ruled out.

- The laptop's Intel AX211 driver reports support for **0** extra Wi-Fi connections, so it cannot join two normal networks.
- It can hold a **Wi-Fi Direct** link to a phone at the same time. This worked, but it was not faster: **21.7 Mbps** together against **25.3 Mbps** for home Wi-Fi alone.
- The likely reason is that home Wi-Fi used channel 44 and the phone link used channel 157, so one radio kept switching between them.

### Step 3: Check that combining is worth it at all

**Why:** before buying a USB Wi-Fi adapter, it made sense to test the idea with a cable.

| USB tethering test | Home Wi-Fi alone | Both together |
| --- | --- | --- |
| Test script, median of 3 rounds | 21.0 Mbps | 30.2 Mbps |
| Desktop app, 146 MB file | 23.1 and 26.3 Mbps | 29.8 Mbps (one run) |

One of the three script rounds was slower together, so the gain depends on how good mobile data is at that moment.

### Step 4: Find a way without the cable

**Why:** the cable worked but was not wanted. A research brief with nine papers was written for a second AI tool, and its report supported the same idea.

The idea is that the laptop does not need two connections. The phone joins the same home Wi-Fi, and an app on it fetches part of the file over mobile data and passes it back.

Before touching the phone, this was simulated in the real desktop app with a 25 Mbps "home" and a 15 Mbps "phone":

| Situation | Time for 40 MB | File correct |
| --- | --- | --- |
| Home only | 13.5 s | Yes |
| Home and phone | 9.1 s | Yes |
| Phone dies halfway | 11.7 s | Yes |
| Phone freezes halfway | 12.3 s | Yes |
| Phone unreachable | 13.5 s | Yes |

So the download engine already supports a phone path, and a failing phone did not make it slower than home Wi-Fi alone.

### Step 5: Try it on the real phone

**Why:** a simulation cannot show whether a real phone and router allow it.

An existing open-source app, [5G Proxy Pro](https://f-droid.org/en/packages/com.tokyoxpa3.androidproxy/), was used after reviewing the safety-related parts of its code and checking its download against F-Droid's published hash.

| Question | Result |
| --- | --- |
| Can the laptop reach the phone over home Wi-Fi? | Yes |
| Does the phone's share really use mobile data? | Yes. It stopped when mobile data was turned off |
| Does it keep working with the screen off? | Yes, in short tests |
| Does a password keep others out? | Yes. Without one, anyone who can reach it can use it |
| Does the phone's Wi-Fi slow its mobile data? | No clear effect |
| Is it faster? | **Not measured** |

Mobile data only reached about 1-3 Mbps on 5G (1 bar) and 3-7 Mbps on 4G (4 bars) that evening. A minimum of 8 Mbps had been set before running the full test, so it was not run. A second attempt around midday on 27 December was no better: 0.5-3.5 Mbps on 5G and 1.9-3.9 Mbps on 4G. Mobile data at this home is probably too slow for the method to help.

### Step 6: Look for other options

**Why:** to check that nothing better was being missed.

The [research report](../reports/Combining%20Wi%20Fi%20and%20phone%20data.md) found no method that should be faster than the phone proxy, because all of them are limited to home speed plus mobile speed. Two are worth testing because they cover other apps: Speedify Pair & Share, and the free tool mihomo.

### Step 7: Build the Wi-Fi logger

**Why:** the measurements, prediction model and channel advisor all depend on its data, and it needs neither the phone nor fast mobile data.

`scripts/wifi_logger.py` records nearby access points and the current connection. The first real run found only 1 access point, because Windows was returning a saved list. The logger now asks for a new scan first, and found 7 in each of three scans. Every value matched the raw output.

### Step 8: Make the repository trustworthy

**Why:** seven issues were opened listing what had to be fixed before new features. The most urgent were credit, honest history and automatic checks that had never passed.

- **Credit and name:** Plexo is credited in the README and `NOTICE.md`. The app was renamed WiFiFusion, so WiFiAnalyzer means only this coursework.
- **History:** `HISTORY.md` says which commit dates do not show when work happened.
- **Checks:** pull requests are now checked for style, types, unit tests and app tests, and all five that made these changes passed. Ten tests failed every night on Linux before. The last full run there had one failure out of 567.
- **Still open:** one upload test on Linux and one scheduling test on Windows fail now and then. The cause is not known.

### Step 9: Build the channel advisor

**Why:** it is the only other graded part that needs nothing but the logger's recordings.

`scripts/channel_advisor.py` compares 2.4 GHz channels 1, 6 and 11 by how much nearby networks overlap them. It gives no advice from fewer than 10 fresh scans. In a first check of 12 scans over about three minutes, channels 6 and 11 tied at 1.00 and channel 1 scored 2.67. A separate calculation from the raw output gave the same scores. That is one short recording in one place, and nothing yet shows that following the advice improves speed.

### Step 10: Build the speed measurement tool

**Why:** the prediction model needs pairs of signal strength and real speed.

`scripts/measure_throughput.py` runs iperf3 and records the signal just before and after each test. A failed test never becomes a speed of zero. A test is excluded if the laptop changed access point, a reading failed, or a reading was more than five seconds away. It also refuses to measure over anything but Wi-Fi. It has only been tested against the laptop itself, so it has produced no real results yet.

### Step 11: Build the prediction script

**Why:** the code could be written and checked while waiting for the second computer, and deciding the method before seeing any data keeps the evaluation fair.

`scripts/train_model.py` tests whether signal strength predicts speed better than always guessing the average. It holds back whole sessions, and gives no verdict when there is too little data. It has been tested only with invented numbers, so it says nothing yet about the real Wi-Fi.

## 3. What we learned

1. **One radio on two channels loses the gain.** Using one shared Wi-Fi network avoids that.
2. **Mobile speed matters more than the method.** On 25 Mbps home internet, the most that can be gained is 4% from 1 Mbps, 20% from 5 Mbps and 60% from 15 Mbps.
3. **4G can beat 5G.** It did at the test location, where 5G was weak.
4. **The downloader fills a gap.** No popular download manager was confirmed to split one file between a normal connection and a phone proxy.

## 4. Direction from here

### Now: get one honest number

Run `tools/two-link-test.py` somewhere with better mobile coverage: five pairs, home Wi-Fi alone against both together. It passes only if all of these are true:

- At least 15% faster (median)
- Faster in at least four of five pairs
- The phone uses a different internet connection from home
- Every downloaded file is identical

Then test Speedify in the same session for comparison.

### If it passes

1. Teach the desktop app to find the phone and add it as a second path.
2. Build a small Android app with one button, "Help my laptop". One-time setup would still need a few permission screens, because Android does not let apps skip them.
3. Include the safety and failure handling found in testing: a secret key from a QR code, listening only on the home network, a daily data limit, a mobile speed check first, and a suggestion to use 4G when 5G is weak.

### If it does not pass

Report that result as it is. Keep USB tethering as the working method, and try again somewhere with better mobile data. A USB Wi-Fi adapter would not help, because it uses the same mobile signal.

### At the same time: the graded CO4 work

This does not depend on the phone, and should not wait for it. In order:

1. ~~`wifi_logger.py`~~ (done)
2. Paired iperf3 throughput measurements (tool built; needs a second computer on Ethernet)
3. Linear regression compared with a mean baseline (script built; needs the measurements)
4. ~~Channel advisor~~ (built; a before-and-after speed test is still needed)
5. Three-access-point Packet Tracer topology

The full plan is in [ROADMAP.md](ROADMAP.md).

## 5. Limits of these results

- They come from one laptop, one phone, one home and a few short tests. Speeds changed a lot between runs.
- The simulation used ideal, steady speeds. Real gains will be lower.
- Sites that do not allow a file to be downloaded in parts get no speed-up.
- Downloads inside other apps, such as Steam, are not covered by the current downloader.
- Mobile plans may limit sharing data with other devices.

## Where to find things

| What | Where |
| --- | --- |
| Setup and handoff notes | [HANDOFF.md](../HANDOFF.md) |
| Test tools | `tools/` |
| Other options, ranked | [Research report](../reports/Combining%20Wi%20Fi%20and%20phone%20data.md) |
| Prompt used for the second research report | [CABLE_FREE_RESEARCH_PROMPT.md](CABLE_FREE_RESEARCH_PROMPT.md) |
| CO4 plan | [ROADMAP.md](ROADMAP.md) and [EXPERIMENT_PROTOCOL.md](EXPERIMENT_PROTOCOL.md) |
