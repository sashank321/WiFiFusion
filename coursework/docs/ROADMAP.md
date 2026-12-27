# Implementation roadmap

Build the smallest working measurement path first. A dashboard can follow after the data pipeline produces trustworthy results.

## Stage 0: Prepare the project

- [x] Document scope and distinguish planned features from completed work.
- [x] Add setup instructions, data schemas, and a measurement protocol.
- [x] Add folders, dependency declarations, and Git ignore rules.
- [ ] Verify a working WSL/Python environment and analysis imports.
- [ ] Confirm access to the AP and wired server.
- [ ] Reconcile the local files with the existing GitHub repository.

## Stage 1: Build `wifi_logger.py`

**Done on 26 December 2026.** Three scheduled scans on the project laptop each recorded 7 access points, and every value matched the retained raw output. The tests cover multiple access points, blank names, disconnected state, access denied and another display language.

- Invoke `netsh.exe wlan show networks mode=bssid` and `netsh.exe wlan show interfaces` from Python with timeouts and explicit return-code checks.
- Preserve raw output locally; handle encoding and the actual device's output language.
- Parse AP observations separately from the connected-interface reading. Normalize BSSID formatting; deduplicate a scan by interface and BSSID.
- Save UTC timestamps and a unique scan ID; append CSV rows using `data/templates/scans.csv`.
- Add a configurable interval with a 60-second default and a finite scan count for smoke checks.
- Log failed commands, missing fields, permission errors, and unsupported formats as events. Support clean Ctrl+C shutdown.

Acceptance: run at least three scheduled scans on the actual laptop. Confirm CSV timestamps and values against the retained raw output. Meaningful parser tests should cover multiple APs, blank SSIDs, disconnected state, and access-denied output.

## Stage 2: Pair signal and throughput

**The measurement tool is built** (27 December 2026): `scripts/measure_throughput.py`. It has been tested only against the laptop itself, so no real measurement exists yet. The pilot needs a second computer on Ethernet.

- Implement a measurement runner, using `data/templates/measurements.csv` and `sessions.csv`.
- Capture connected-interface readings immediately before and after each iperf3 test; record both signal values and BSSIDs.
- Preserve per-test JSON, duration, direction, run/session IDs, and failure events.
- Convert receiver throughput to Mbps. Exclude failed tests and tests that roam away from the intended AP from model training.
- Collect the pilot, then review pairing quality before extending the campaign.

Acceptance: a successful test can be traced from its measurement row to raw output, connected AP readings, and session settings. A failed test produces an explicit failure record without a fake throughput value.

## Stage 3: Analyze and predict

**The script is built** (27 December 2026): `scripts/train_model.py`. It has been tested only with invented measurements, so there is no result yet.

- Inspect coverage across signal levels, distances, and sessions; plot measured throughput against signal.
- Train a simple `LinearRegression` using pre-test connected signal percentage.
- Compare with `DummyRegressor(strategy="mean")` on the same held-out sessions.
- Fit preprocessing only on training data. Save the split IDs and random seed, where applicable.
- Report MAE in Mbps, sample/session counts, direction, settings, and limitations. Include a measured-versus-predicted plot.

Acceptance: an analysis script or notebook reruns from the documented processed input. All rows from a collection session remain on one side of the train/test split. Report an inconclusive result if data is insufficient.

## Stage 4: Add channel advice

**The advisor is built** (27 December 2026): `scripts/channel_advisor.py`. Its tests cover co-channel, adjacent-channel, duplicate-BSSID, unknown-band and empty inputs. Whether its advice improves speed is not tested; that needs iperf3 results before and after a channel change.

- Filter to explicitly identified 2.4 GHz observations and the project's 20 MHz planning assumptions.
- Rank candidate channels 1, 6, and 11 using the initial score in the experiment protocol.
- Exclude the test AP BSSID; deduplicate each scan and average scores over valid scans.
- Report scores, observation window, missing/unknown-band exclusions, and ties. Return insufficient evidence for empty scans.
- Keep recommendations advisory. Measure any applied change separately.

Acceptance: controlled fixtures for co-channel, adjacent-channel, duplicate-BSSID, unknown-band, and empty inputs produce explainable results. No throughput improvement is inferred from score alone.

## Stage 5: Complete Packet Tracer and reporting

Follow [PACKET_TRACER_GUIDE.md](PACKET_TRACER_GUIDE.md). The network itself has not been built yet.

- Create three APs connected through a switch, using channels 1, 6, and 11 where supported by the chosen devices.
- Configure compatible IP addressing and wireless security; connect clients and verify association and pings.
- Save the `.pkt` file in `packet_tracer/` and record Packet Tracer version, device choices, and supported channel-width settings.
- Add topology screenshots and a short verification table to `reports/`.
- Update the README with actual application commands, results, environment versions, and remaining limitations.

Acceptance: reopen the saved topology and reproduce the documented connectivity checks. Physical measurements and simulation findings are labelled separately in the final report.

## First working session

Prepare the environment, retain one real scan/interface output sample, verify one iperf3 test against the wired server, then implement the logger. That is the first milestone; model work follows valid measurements.
