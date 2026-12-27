# Data dictionary

The CSV files in `data/templates/` contain headers only. They define the initial collection format and contain no measurements. Copy them to a session folder under `data/raw/` when collection begins.

Use UTF-8 CSV, a header row, decimal points, and standard CSV quoting. Timestamps use UTC ISO 8601 with `Z`, for example `2026-11-29T09:30:00Z` (format example only). Use empty cells for unavailable values, never zero as a substitute. IDs must be stable and unique within the campaign. Normalize BSSIDs to lowercase colon-separated form.

## `sessions.csv`: one row per collection session

| Field | Meaning |
| --- | --- |
| `session_id` | Unique collection session; grouping key for model evaluation |
| `started_at_utc` | Session start timestamp |
| `location_label` | Local label for the test site |
| `client_adapter` | Adapter make/model |
| `client_os` | Windows version and WSL distribution/version/network mode |
| `ap_bssid` | Intended test radio identifier |
| `band_ghz` | Confirmed band, such as 2.4 or 5; blank if unknown |
| `channel` | AP channel number |
| `channel_width_mhz` | Recorded configuration, such as 20; blank if unknown |
| `server_ip` | Wired server's LAN address |
| `client_iperf_version`, `server_iperf_version` | Exact program versions |
| `notes` | Obstacles, layout, settings, and background traffic observations |

Start a new session when important settings change. Store exact commands and additional configuration details alongside the raw outputs.

## `scans.csv`: one row per interface/BSSID in a scan

| Field | Meaning |
| --- | --- |
| `scan_id` | Unique invocation ID, shared by rows from that scan |
| `session_id` | Reference to `sessions.csv` |
| `observed_at_utc` | Command observation timestamp; not proof of fresh RF capture |
| `interface` | Windows adapter/interface label |
| `ssid` | Network name; may be blank for hidden networks |
| `bssid` | Observed radio identifier |
| `signal_percent` | Windows-reported quality, 0 through 100; not measured dBm |
| `channel` | Advertised channel number |
| `band_ghz` | Explicitly confirmed band; blank if not reliably available |
| `radio_type` | Reported radio standard, when available |
| `raw_output_file` | Project-relative path to retained command output |

`netsh` prints a list saved by Windows, which can shrink to only the connected network. The logger therefore asks Windows for a new scan first, and the scan event says `fresh scan requested`, `fresh scan refused` or `saved list only`. Use only `fresh scan requested` rows for channel advice.

A failed or empty scan produces an event, not a fictitious AP row. The logger must preserve enough event information to distinguish an empty observation from a command/parser failure.

## `measurements.csv`: one row per throughput invocation

| Field | Meaning |
| --- | --- |
| `run_id` | Unique invocation ID; repeated tests get separate IDs |
| `session_id` | Reference to session metadata |
| `started_at_utc`, `ended_at_utc` | Test timestamps |
| `distance_m` | Measured client-to-AP distance in metres |
| `direction` | `upload` (client to server) or `download` (reverse mode) |
| `duration_s` | Requested duration in seconds |
| `bssid_before`, `bssid_after` | Connected radio immediately before/after the test |
| `signal_before_at_utc`, `signal_after_at_utc` | Timestamps for connected-interface readings |
| `signal_before_percent`, `signal_after_percent` | Reported quality, 0 through 100 |
| `rx_link_mbps`, `tx_link_mbps` | Pre-test connected link rates, when available; not throughput |
| `throughput_mbps` | Receiver `end.sum_received.bits_per_second / 1_000_000` from successful iperf3 JSON |
| `status` | `ok`, `failed`, or `excluded`; only `ok` rows enter modelling |
| `reason` | Failure/exclusion reason; blank for valid rows |
| `iperf_json_file` | Project-relative path to original per-test JSON |
| `interface_before_file`, `interface_after_file` | Paths to retained connected-interface output |
| `notes` | Movement, obstacles, traffic, or other observations |

Join by `session_id` and explicitly associated run/scan IDs; never join all observations from the same SSID blindly. The connected BSSID must match the intended session AP. Keep direction, band, and session settings consistent for the first signal-only model. Do not interpolate missing targets.

## `events.csv`: failures and collection events

| Field | Meaning |
| --- | --- |
| `event_id` | Unique event ID |
| `session_id` | Collection session |
| `observed_at_utc` | Event timestamp |
| `operation` | `scan`, `interface`, or `iperf` |
| `related_id` | Related scan/run ID |
| `status` | `ok`, `empty`, `failed`, or `unsupported_format` |
| `exit_code` | Command exit code when available |
| `message` | Diagnostic detail without credentials |
| `raw_output_file` | Retained stdout/stderr location |

## Local and shared data

Raw and processed datasets are ignored by Git by default because command output can include network names and device identifiers. Keep originals for verification. Share only reviewed, sanitized examples and retain consistent replacement BSSID/session identifiers so joins remain meaningful.
