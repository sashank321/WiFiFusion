"""Record nearby Wi-Fi access points and the current connection using Windows netsh.

Works from Windows Python or from Python in WSL, with the standard library only.
Run from the coursework folder:

    python scripts/wifi_logger.py --scans 3 --interval 10     quick check
    python scripts/wifi_logger.py --location "bedroom desk"   every 60 s until Ctrl+C

Each run creates data/raw/<session>/ with sessions.csv, scans.csv, events.csv and the
untouched command output in raw/. Column meanings are in docs/DATA_DICTIONARY.md.
netsh only prints Windows' saved list, which can shrink to just the connected network. So each
scan first asks Windows to look again (WlanScan) and waits a few seconds. Use --cached to skip
that while a throughput test is running. A row is still not proof of a fresh radio reading.
"""
import argparse
import base64
import csv
import ctypes
import os
import platform
import re
import shutil
import subprocess
import sys
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

PROJECT = Path(__file__).resolve().parent.parent
TIMEOUT_S = 20
REFRESH_WAIT_S = 4  # Windows drivers are expected to finish a scan within 4 seconds.
SCAN_COMMAND = ['wlan', 'show', 'networks', 'mode=bssid']
INTERFACE_COMMAND = ['wlan', 'show', 'interfaces']
MAC = re.compile(r'^[0-9a-f]{2}(:[0-9a-f]{2}){5}$')


class UnsupportedFormat(Exception):
    """The output is not in a layout this parser knows, for example another language."""


# ---------- parsing: text in, dictionaries out ----------

def split_field(line):
    """'    Signal : 81%  ' -> ('signal', '81%'). SSIDs may contain colons, so split only once."""
    key, separator, value = line.partition(':')
    return (key.strip().lower(), value.strip()) if separator else (None, None)


def normalize_bssid(value):
    value = value.strip().lower().replace('-', ':')
    return value if MAC.match(value) else ''


def number(value, low=None, high=None):
    """The leading number as text, or '' when it is missing or outside the allowed range."""
    match = re.match(r'\d+(\.\d+)?', value or '')
    if not match:
        return ''
    if (low is not None and float(match[0]) < low) or (high is not None and float(match[0]) > high):
        return ''
    return match[0]


def band(value):
    """Only a band that Windows states outright; never guessed from the channel."""
    match = re.match(r'(2\.4|5|6)\s*GHz', value or '', re.IGNORECASE)
    return match[1] if match else ''


def parse_networks(text):
    """Return (rows, duplicates) from 'netsh wlan show networks mode=bssid'.

    No rows means Windows reported zero networks. Anything unrecognised raises UnsupportedFormat.
    """
    rows, seen = [], set()
    interface, ssid, row = '', '', None
    duplicates, reported, saw_interface = 0, None, False
    for line in text.splitlines():
        count = re.match(r'\s*There (?:is|are) (\d+) networks? currently visible', line)
        if count:
            reported = (reported or 0) + int(count[1])
            continue
        key, value = split_field(line)
        if key is None:
            continue
        if key == 'interface name':
            interface, ssid, row, saw_interface = value, '', None, True
        elif re.fullmatch(r'ssid \d+', key):
            ssid, row = value, None
        elif re.fullmatch(r'bssid \d+', key):
            bssid = normalize_bssid(value)
            if not bssid:
                raise UnsupportedFormat('A BSSID line did not contain a hardware address')
            row = {'interface': interface, 'ssid': ssid, 'bssid': bssid,
                   'signal_percent': '', 'channel': '', 'band_ghz': '', 'radio_type': ''}
            if (interface, bssid) in seen:
                duplicates += 1  # Keep reading its fields, but do not record it twice.
            else:
                seen.add((interface, bssid))
                rows.append(row)
        elif row is not None:
            if key == 'signal':
                row['signal_percent'] = number(value, 0, 100)
            elif key == 'channel':
                row['channel'] = number(value, 1)
            elif key == 'band':
                row['band_ghz'] = band(value)
            elif key == 'radio type':
                row['radio_type'] = value
    if not saw_interface or reported is None:
        raise UnsupportedFormat('Expected English netsh network output')
    if reported and not rows:
        raise UnsupportedFormat(f'Windows reported {reported} networks but none could be read')
    return rows, duplicates


def parse_interfaces(text):
    """Return one dictionary per Wi-Fi interface from 'netsh wlan show interfaces'."""
    names = {'name': 'interface', 'description': 'adapter', 'state': 'state', 'ssid': 'ssid',
             'bssid': 'bssid', 'ap bssid': 'bssid', 'band': 'band_ghz', 'channel': 'channel',
             'radio type': 'radio_type', 'receive rate (mbps)': 'rx_link_mbps',
             'transmit rate (mbps)': 'tx_link_mbps', 'signal': 'signal_percent'}
    clean = {'bssid': normalize_bssid, 'band_ghz': band, 'channel': lambda v: number(v, 1),
             'rx_link_mbps': number, 'tx_link_mbps': number,
             'signal_percent': lambda v: number(v, 0, 100)}
    found = []
    for line in text.splitlines():
        key, value = split_field(line)
        field = names.get(key)
        if field == 'interface':
            found.append(dict.fromkeys(names.values(), ''))
        if field and found:
            found[-1][field] = clean.get(field, str)(value)
    if not found or not all(item['state'] for item in found):
        raise UnsupportedFormat('Expected English netsh interface output')
    return found


# ---------- running netsh ----------

def find_netsh():
    windows = os.environ.get('WINDIR')
    candidates = [Path(windows) / 'System32/netsh.exe'] if windows else []
    candidates.append(Path('/mnt/c/Windows/System32/netsh.exe'))
    for path in candidates:
        if path.is_file():
            return str(path)
    return shutil.which('netsh.exe')


# Asking for a scan needs wlanapi.dll. WSL cannot load it, and Python from the Microsoft Store is
# refused (error 5) because it lacks location permission, so Windows PowerShell makes the calls.
POWERSHELL_REFRESH = r"""
$ErrorActionPreference = 'Stop'
Add-Type -Namespace W -Name A -MemberDefinition @'
[DllImport("wlanapi.dll")] public static extern int WlanOpenHandle(uint v, IntPtr r, out uint n, out IntPtr h);
[DllImport("wlanapi.dll")] public static extern int WlanScan(IntPtr h, ref Guid g, IntPtr s, IntPtr i, IntPtr r);
[DllImport("wlanapi.dll")] public static extern int WlanCloseHandle(IntPtr h, IntPtr r);
'@
$n = [uint32]0; $h = [IntPtr]::Zero; $z = [IntPtr]::Zero; $done = 0
if ([W.A]::WlanOpenHandle(2, $z, [ref]$n, [ref]$h) -ne 0) { exit 1 }
foreach ($a in Get-NetAdapter -Physical | Where-Object NdisPhysicalMedium -eq 9) {
    $g = [Guid]$a.InterfaceGuid
    if ([W.A]::WlanScan($h, [ref]$g, $z, $z, $z) -eq 0) { $done++ }
}
[void][W.A]::WlanCloseHandle($h, $z)
if (-not $done) { exit 1 }
"""


def find_powershell():
    windows = os.environ.get('WINDIR')
    root = Path(windows) if windows else Path('/mnt/c/Windows')
    path = root / 'System32/WindowsPowerShell/v1.0/powershell.exe'
    return str(path) if path.is_file() else shutil.which('powershell.exe')


def request_refresh():
    """Ask Windows to look for networks again. Returns True if at least one adapter accepted."""
    shell = find_powershell()
    if not shell:
        return False
    encoded = base64.b64encode(POWERSHELL_REFRESH.encode('utf-16-le')).decode()
    try:
        return subprocess.run([shell, '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
                              stdin=subprocess.DEVNULL, capture_output=True, timeout=TIMEOUT_S).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def decode(data):
    try:
        return data.decode('utf-8-sig')
    except UnicodeDecodeError:
        page = ctypes.windll.kernel32.GetOEMCP() if sys.platform == 'win32' else 437
        return data.decode(f'cp{page}', errors='replace')


def explain_failure(text, code):
    """A short reason without copying network names into the event log."""
    lowered = text.lower()
    if 'location' in lowered and 'permission' in lowered or 'access is denied' in lowered or 'elevation' in lowered:
        return 'Windows refused access. Turn on Location services and allow desktop apps to use it'
    if 'no wireless interface' in lowered:
        return 'No Wi-Fi adapter found'
    if 'powered down' in lowered or 'turned off' in lowered:
        return 'Wi-Fi is turned off'
    if 'wlansvc' in lowered or 'autoconfig service' in lowered:
        return 'The Windows Wi-Fi service (wlansvc) is not running'
    return f'netsh failed with exit code {code}' if code else ''


def utc_now():
    return datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


class Session:
    """One collection session: its folder, CSV files and retained raw output."""

    TABLES = ('sessions', 'scans', 'events')

    def __init__(self, root, netsh, run=subprocess.run, refresh=None, sleep=time.sleep):
        self.id = f"s-{datetime.now(timezone.utc):%Y%m%dT%H%M%SZ}-{uuid.uuid4().hex[:4]}"
        self.folder = Path(root) / self.id
        self.netsh, self.run, self.refresh, self.sleep = netsh, run, refresh, sleep
        (self.folder / 'raw').mkdir(parents=True)
        self.headers = {}
        for name in self.TABLES:
            self.add_table(name)

    def add_table(self, name):
        """Take the columns from the template, and start the file unless this session already has it."""
        header = (PROJECT / f'data/templates/{name}.csv').read_text(encoding='utf-8').splitlines()[0]
        self.headers[name] = header.split(',')
        path = self.folder / f'{name}.csv'
        if not path.exists():
            path.write_text(header + '\n', encoding='utf-8', newline='')

    def append(self, name, rows):
        with open(self.folder / f'{name}.csv', 'a', encoding='utf-8', newline='') as file:
            csv.DictWriter(file, self.headers[name], lineterminator='\n').writerows(rows)

    def event(self, operation, related_id, status, observed, code='', message='', raw=''):
        self.append('events', [{
            'event_id': f'e-{uuid.uuid4().hex[:12]}', 'session_id': self.id, 'observed_at_utc': observed,
            'operation': operation, 'related_id': related_id, 'status': status,
            'exit_code': code, 'message': message, 'raw_output_file': raw}])
        return status

    def command(self, operation, related_id, arguments):
        """Run netsh and keep its exact output. Returns (text, raw path, time, exit code), or None after logging a failure."""
        observed = utc_now()
        try:
            result = self.run([self.netsh, *arguments], stdin=subprocess.DEVNULL,
                              capture_output=True, timeout=TIMEOUT_S)
        except subprocess.TimeoutExpired:
            self.event(operation, related_id, 'failed', observed, message=f'netsh did not answer within {TIMEOUT_S} s')
            return None
        except OSError as error:
            self.event(operation, related_id, 'failed', observed, message=f'netsh could not start: {error.strerror}')
            return None
        path = self.folder / 'raw' / f'{related_id}-{operation}.txt'
        path.write_bytes(result.stdout + (b'\n--- stderr ---\n' + result.stderr if result.stderr else b''))
        try:
            raw = path.relative_to(PROJECT).as_posix()
        except ValueError:
            raw = path.as_posix()
        text = decode(result.stdout)
        reason = explain_failure(text + decode(result.stderr), result.returncode) if result.returncode else ''
        if reason:
            self.event(operation, related_id, 'failed', observed, result.returncode, reason, raw)
            return None
        return text, raw, observed, result.returncode

    def unreadable(self, operation, related_id, output, error):
        text, raw, observed, code = output
        reason = explain_failure(text, 0)
        status = 'failed' if reason else 'unsupported_format'
        return self.event(operation, related_id, status, observed, code, reason or str(error), raw)

    def read_interfaces(self, related_id):
        output = self.command('interface', related_id, INTERFACE_COMMAND)
        if not output:
            return []
        try:
            found = parse_interfaces(output[0])
        except UnsupportedFormat as error:
            self.unreadable('interface', related_id, output, error)
            return []
        message = '; '.join(f"{i['interface']}: {i['state']}" + (f", signal {i['signal_percent']}%" if i['signal_percent'] else '')
                            for i in found)
        self.event('interface', related_id, 'ok', output[2], output[3], message, output[1])
        return found

    def scan(self):
        """Take one scan. Returns (status, number of access points)."""
        scan_id = f"scan-{datetime.now(timezone.utc):%Y%m%dT%H%M%SZ}-{uuid.uuid4().hex[:6]}"
        source = 'saved list only'
        if self.refresh:
            source = 'fresh scan requested' if self.refresh() else 'fresh scan refused, saved list used'
            self.sleep(REFRESH_WAIT_S if source.endswith('requested') else 0)
        output = self.command('scan', scan_id, SCAN_COMMAND)
        if not output:
            return 'failed', 0
        text, raw, observed, code = output
        try:
            rows, duplicates = parse_networks(text)
        except UnsupportedFormat as error:
            return self.unreadable('scan', scan_id, output, error), 0
        self.append('scans', [{'scan_id': scan_id, 'session_id': self.id, 'observed_at_utc': observed,
                               **row, 'raw_output_file': raw} for row in rows])
        notes = [f'{len(rows)} access points', source]
        if duplicates:
            notes.append(f'{duplicates} repeated')
        for field in ('signal_percent', 'channel', 'band_ghz', 'radio_type'):
            missing = sum(not row[field] for row in rows)
            if missing:
                notes.append(f'{field} missing in {missing}')
        status = self.event('scan', scan_id, 'ok' if rows else 'empty', observed, code, '; '.join(notes), raw)
        self.read_interfaces(scan_id)
        return status, len(rows)

    def describe(self, location, notes):
        """Write the session row, leaving anything we cannot confirm blank."""
        started = utc_now()
        connected = [i for i in self.read_interfaces(f'{self.id}-start') if i['state'].lower() == 'connected']
        link = connected[0] if len(connected) == 1 else {}
        self.append('sessions', [{
            'session_id': self.id, 'started_at_utc': started, 'location_label': location,
            'client_adapter': link.get('adapter', ''), 'client_os': platform.platform(),
            'ap_bssid': link.get('bssid', ''), 'band_ghz': link.get('band_ghz', ''),
            'channel': link.get('channel', ''), 'notes': notes}])


def collect(session, scans, interval, clock=time.monotonic, sleep=time.sleep):
    """Scan on a steady schedule. scans=0 continues until Ctrl+C. Returns {status: count}."""
    totals, done, start = {}, 0, clock()
    try:
        while not scans or done < scans:
            status, found = session.scan()
            done += 1
            totals[status] = totals.get(status, 0) + 1
            print(f"{datetime.now():%H:%M:%S}  scan {done}{f' of {scans}' if scans else ''}: {status}, {found} access points", flush=True)
            if scans and done >= scans:
                break
            # Aim for the next slot from the start time; skip slots missed by a slow scan or sleep mode.
            sleep(interval - (clock() - start) % interval)
    except KeyboardInterrupt:
        print('Stopped. Everything recorded so far is saved.')
    return totals


def main(argv=None):
    parser = argparse.ArgumentParser(description='Record nearby Wi-Fi access points with netsh.')
    parser.add_argument('--scans', type=int, default=0, help='number of scans; 0 (default) runs until Ctrl+C')
    parser.add_argument('--interval', type=float, default=60, help='seconds between scans (default 60)')
    parser.add_argument('--location', default='', help='your own label for this place')
    parser.add_argument('--notes', default='', help='obstacles, layout or other remarks')
    parser.add_argument('--output', type=Path, default=PROJECT / 'data/raw', help='where session folders are created')
    parser.add_argument('--cached', action='store_true', help='read the saved list only, without asking for a new scan')
    args = parser.parse_args(argv)
    if args.scans < 0 or args.interval < 10:
        parser.error('--scans cannot be negative and --interval must be at least 10 seconds')
    netsh = find_netsh()
    if not netsh:
        print('netsh.exe was not found. Run this on Windows, or in WSL on Windows.', file=sys.stderr)
        return 2
    session = Session(args.output.resolve(), netsh, refresh=None if args.cached else request_refresh)
    print(f'Session {session.id}\nSaving to {session.folder}')
    try:
        session.describe(args.location, args.notes)
    except KeyboardInterrupt:
        print('Stopped before the first scan.')
        return 1
    totals = collect(session, args.scans, args.interval)
    print('Finished: ' + (', '.join(f'{count} {status}' for status, count in totals.items()) or 'no scans'))
    if not totals.get('ok') and not totals.get('empty'):
        print(f"No scan worked. See {session.folder / 'events.csv'}", file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
