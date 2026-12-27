# Experiment protocol

## Goal and setup

Test whether connected signal percentage helps predict local TCP throughput under a recorded configuration. Separately estimate channel crowding from visible APs.

Use a Wi-Fi client, a fixed test AP, and an Ethernet-connected server. Record the AP/radio BSSID, band, channel, channel width, server IP, client adapter, OS/WSL details, and iperf3 versions in `sessions.csv`. Confirm the client is actually associated with the intended AP.

## Pilot and collection campaign

1. Start a unique session and record room layout, obstacles, device settings, and background traffic notes.
2. Run a pilot at two positions, with three repeated 20-second upload tests at each. Confirm JSON parsing, timestamps, and signal pairing before collecting more.
3. For the initial full campaign, propose positions of 1, 3, 5, 8, and 10 metres, with three repetitions at each position in at least three separate sessions. This is a planning target of 45 tests per direction, not an established adequate sample size.
4. Randomize or rotate the position order between sessions. Keep client orientation and settings consistent and record unavoidable changes.
5. Capture connected-interface output immediately before and after each test. Use the pre-test signal as the initial model feature and retain both observations to inspect stability.
6. Allow an initial pairing limit of five seconds between the pre-reading and test start, and between test end and post-reading. Treat this as a pilot setting to review; do not silently pair distant readings.
7. Mark a test as excluded if the target AP changes, a reading fails, or pairing exceeds the chosen limit. Preserve its raw record and reason.
8. Keep upload and download runs separate. Add reverse tests as a separate series if time permits; do not pool the two directions into a signal-only model.

The 60-second background logger provides scan history. It does not replace the immediate connected-interface readings used for throughput pairing. Coordinate background scans so they do not initiate a scan during an active throughput test; record the collection schedule.

Use a unique `run_id` for every iperf3 invocation and a new raw JSON filename. Save the exact command, UTC start/end times, and exit status. Never replace failures with zeros or selectively remove valid slow runs.

`scripts/measure_throughput.py` follows these steps: it records the reading before and after, applies the five-second limit and the access point check, and writes a row for every test, including failed and excluded ones. Do not run the background logger at the same time without `--cached`, because a scan can disturb a test.

## Evaluation

Split by whole collection session, using `session_id` as the grouping unit. For an initial three-session campaign, train on two sessions and reserve the third; report that one held-out session gives limited evidence. With more sessions, grouped cross-validation can estimate variability. Keep all repeat measurements from a session together.

Start with one feature, `signal_before_percent`, and receiver TCP throughput in Mbps as the target. Compare linear regression with a baseline that always predicts the training-set mean. Fit any transformations on training data only. Choose model/settings before inspecting final test errors.

Save train/test session IDs, counts of valid and excluded rows, software versions, MAE in Mbps for both predictors, and plots. Record the range of signal levels tested. Avoid claiming generalization to different adapters, bands, APs, or sites without additional measurements. For too little or nearly constant data, collect more and report the limitation.

`scripts/train_model.py` implements this evaluation. It adds these choices:

- It gives no verdict from fewer than 3 sessions, fewer than 15 valid tests, or a signal range under 10 points. These are starting points, not proven sample sizes.
- With exactly three sessions it holds out the latest. With more, it holds out each session in turn.
- It refuses to combine sessions that differ in access point, band, channel, channel width or server, and it never mixes upload with download.
- The line drawn on the signal chart is fitted to all valid tests and only describes them. The reported errors come from held-out sessions.

## Initial channel scoring rule

This rule is a proposed heuristic to implement and evaluate, rather than a measurement of airtime utilization:

- Consider only observations with confirmed `band_ghz = 2.4`, under the 20 MHz planning assumption. Do not infer band from channel number alone when it is ambiguous.
- Deduplicate each valid scan by interface/BSSID and exclude the test AP's BSSID.
- For candidate `c` in `{1, 6, 11}`, each observed AP on channel `k` contributes `max(0, 1 - abs(c - k) / 5)`.
- Sum contributions per scan, then average over valid scans in the chosen window. A lower score means less estimated AP overlap under this rule.
- Show all candidate scores and the number of valid scans. Report tied candidates together. No AP observations means insufficient evidence, not a justified channel winner.

`scripts/channel_advisor.py` implements this rule and adds four choices of its own:

- It uses only scans the logger marked `fresh scan requested`, because a saved list can hide neighbours.
- It gives advice only after at least 10 such scans. That number is a starting point, not a proven sample size.
- Its scores leave out the connected access point. A router's 2.4 GHz radio has a different BSSID from its 5 GHz one, so it warns when another radio shares the connected network's name. Use `--exclude-own-name`, or `--exclude BSSID` if the router uses a different name on 2.4 GHz.
- It warns when recordings from different places are mixed.

This deliberately simple score does not model actual channel utilization, AP traffic, channel width variations, non-Wi-Fi interference, or hidden transmitters. If observation bands or widths cannot support the assumptions, report the limitation. Evaluate any approved manual channel change through repeated before-and-after throughput tests with the same setup.

## Packet Tracer evidence

Create three APs and wireless clients with a switch connecting the APs. Use channels 1, 6, and 11 for the 2.4 GHz exercise where the selected devices support those settings. Record any simulator setting that is unavailable, including channel width. Verify association, addressing, and ping connectivity.

Save the topology and screenshots. Use the simulation to demonstrate configuration and reachability; use physical measurements to evaluate throughput and the regression model.
