"""Compare 2.4 GHz channels 1, 6 and 11 by how much nearby networks overlap them.

Reads recordings made by wifi_logger.py. Run from the coursework folder:

    python scripts/channel_advisor.py                      the newest recording
    python scripts/channel_advisor.py --exclude-own-name   leave out your own router's radios
    python scripts/channel_advisor.py data/raw/s-... --json

The rule is in docs/EXPERIMENT_PROTOCOL.md: each access point on channel k adds
max(0, 1 - |c - k| / 5) to candidate c, averaged over the scans. Lower means less overlap.
It is an estimate from visible networks, not a measurement of speed or of how busy they are.
"""
import argparse
import csv
import json
import sys
from pathlib import Path

PROJECT = Path(__file__).resolve().parent.parent
CANDIDATES = (1, 6, 11)
MIN_SCANS = 10
SAME = 1e-9  # Scores closer than this are a tie, not a rounding difference.


def overlap(candidate, channel):
    return max(0.0, 1 - abs(candidate - channel) / 5)


def read_rows(folder, name):
    with open(Path(folder) / f'{name}.csv', encoding='utf-8', newline='') as file:
        return list(csv.DictReader(file))


def load(folder):
    """One recording: its session row, usable scan IDs, rejected scan count and access point rows."""
    sessions = read_rows(folder, 'sessions')
    events = [e for e in read_rows(folder, 'events') if e['operation'] == 'scan']
    # A saved list can shrink to only the connected network, so it says little about neighbours.
    fresh = [e['related_id'] for e in events if e['status'] == 'ok' and 'fresh scan requested' in e['message']]
    return {'session': sessions[0] if sessions else {}, 'fresh': fresh,
            'rejected': len(events) - len(fresh), 'rows': read_rows(folder, 'scans')}


def own_radios(recording):
    """BSSIDs that carry the connected network's name, or only the connected one if it has none."""
    connected = recording['session'].get('ap_bssid', '')
    names = {r['ssid'] for r in recording['rows'] if connected and r['bssid'] == connected and r['ssid']}
    return {r['bssid'] for r in recording['rows'] if r['ssid'] in names} | ({connected} if connected else set())


def advise(recordings, exclude=(), exclude_own_name=False, min_scans=MIN_SCANS):
    exclude = {b.lower().replace('-', ':') for b in exclude}
    per_scan, seen = [], set()
    unknown_band = bad_channel = counted_own = 0
    for recording in recordings:
        connected = recording['session'].get('ap_bssid', '')
        own = own_radios(recording)
        skip = exclude | (own if exclude_own_name else {connected})
        by_scan = {scan: {} for scan in recording['fresh']}
        for row in recording['rows']:
            if row['scan_id'] not in by_scan or row['bssid'] in skip:
                continue
            if not row['band_ghz']:
                unknown_band += 1
                continue
            if row['band_ghz'] != '2.4':
                continue
            if not row['channel'].isdigit() or not 1 <= int(row['channel']) <= 14:
                bad_channel += 1
                continue
            by_scan[row['scan_id']][row['interface'], row['bssid']] = int(row['channel'])
            seen.add(row['bssid'])
            counted_own += row['bssid'] in own
        per_scan += [{c: sum(overlap(c, k) for k in points.values()) for c in CANDIDATES} for points in by_scan.values()]

    result = {'scans': len(per_scan), 'rejected_scans': sum(r['rejected'] for r in recordings),
              'access_points': len(seen), 'unknown_band_rows': unknown_band, 'bad_channel_rows': bad_channel,
              'own_name_counted': counted_own > 0,
              'locations': sorted({r['session'].get('location_label', '') for r in recordings} - {''}),
              'scores': {}, 'lowest': [], 'status': 'ok', 'reason': ''}
    if per_scan:
        for c in CANDIDATES:
            values = [scan[c] for scan in per_scan]
            result['scores'][c] = {'mean': sum(values) / len(values), 'min': min(values), 'max': max(values),
                                   'lowest_in_scans': sum(scan[c] <= min(scan.values()) + SAME for scan in per_scan)}
    if not per_scan:
        result.update(status='insufficient', reason='no usable scans')
    elif not seen:
        result.update(status='insufficient', reason='no neighbouring 2.4 GHz access points were seen')
    else:
        best = min(s['mean'] for s in result['scores'].values())
        result['lowest'] = [c for c in CANDIDATES if result['scores'][c]['mean'] <= best + SAME]
        if len(per_scan) < min_scans:
            result.update(status='insufficient', reason=f'only {len(per_scan)} usable scans; at least {min_scans} are needed')
    return result


def describe(result):
    lines = [f"Scans used: {result['scans']} (left out: {result['rejected_scans']} that failed, were empty or were not fresh)",
             f"Neighbouring 2.4 GHz access points: {result['access_points']}"]
    if result['scores']:
        lines += ['', 'Channel  Overlap score  Range          Lowest in']
        lines += [f"{c:>7}  {s['mean']:>13.2f}  {s['min']:.2f} to {s['max']:.2f}   {s['lowest_in_scans']} of {result['scans']} scans"
                  for c, s in result['scores'].items()]
    lines.append('')
    if result['status'] != 'ok':
        lines.append(f"Not enough evidence for advice: {result['reason']}.")
    elif len(result['lowest']) > 1:
        lines.append(f"Tie between channels {' and '.join(map(str, result['lowest']))}: the least estimated overlap.")
    else:
        lines.append(f"Channel {result['lowest'][0]} has the least estimated overlap.")
    if result['own_name_counted']:
        lines.append("Warning: radios with your own network's name were counted as neighbours. If they are your router, "
                     'run again with --exclude-own-name.')
    if len(result['locations']) > 1:
        lines.append(f"Warning: this mixes locations ({', '.join(result['locations'])}). Advice is per place.")
    if result['unknown_band_rows'] or result['bad_channel_rows']:
        lines.append(f"Left out: {result['unknown_band_rows']} readings with no band and {result['bad_channel_rows']} with an unusable channel.")
    lines.append('This assumes 20 MHz channels and does not know how busy each network is. A lower score is not proof of '
                 'more speed: compare iperf3 results before and after a change.')
    return '\n'.join(lines)


def main(argv=None):
    parser = argparse.ArgumentParser(description='Estimate overlap on 2.4 GHz channels 1, 6 and 11.')
    parser.add_argument('recordings', nargs='*', type=Path, help='recording folders; default is the newest in data/raw')
    parser.add_argument('--exclude', action='append', default=[], metavar='BSSID', help='also leave out this access point')
    parser.add_argument('--exclude-own-name', action='store_true', help="leave out every radio with the connected network's name")
    parser.add_argument('--min-scans', type=int, default=MIN_SCANS, help=f'usable scans needed for advice (default {MIN_SCANS})')
    parser.add_argument('--json', action='store_true', help='print the full result as JSON')
    args = parser.parse_args(argv)
    if args.min_scans < 1:
        parser.error('--min-scans must be at least 1')
    folders = args.recordings or sorted((PROJECT / 'data/raw').glob('s-*'))[-1:]
    if not folders:
        print('No recordings found. Run scripts/wifi_logger.py first.', file=sys.stderr)
        return 2
    try:
        recordings = [load(folder) for folder in folders]
    except (OSError, KeyError) as error:
        print(f'Could not read the recording: {error}', file=sys.stderr)
        return 2
    result = advise(recordings, args.exclude, args.exclude_own_name, args.min_scans)
    print(json.dumps(result, indent=2) if args.json else describe(result))
    return 0 if result['status'] == 'ok' else 1


if __name__ == '__main__':
    sys.exit(main())
