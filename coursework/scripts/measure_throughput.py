"""Measure Wi-Fi throughput with iperf3 and pair each test with the signal just before and after it.

Needs a second computer on the router by Ethernet cable, running:  iperf3 -s
Run from the coursework folder on Windows or in WSL (iperf3 may be installed in either):

    python scripts/measure_throughput.py --server 192.168.1.10 --distance 3 --location "bedroom"
    python scripts/measure_throughput.py --server 192.168.1.10 --distance 5 --session data/raw/s-...

The first command starts a session and prints the second one for the next position. Start a new
session whenever the room, router settings or server change. Every test gets a row in
measurements.csv; a failed test has no throughput, never a zero. Columns: docs/DATA_DICTIONARY.md.

To check the tool without a second computer, run "iperf3 -s" here and add --self-test with
--server 127.0.0.1. Those rows are marked excluded, because they never cross the Wi-Fi.
"""
import argparse
import csv
import ipaddress
import json
import platform
import re
import shutil
import statistics
import subprocess
import sys
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

import wifi_logger as w

PAIRING_LIMIT_S = 5  # The protocol's pilot limit between a signal reading and the test.


class ToolError(Exception):
    """Something the user has to fix before measuring."""


def find_iperf(run=subprocess.run):
    """The command that starts iperf3 here, and its version. On Windows it may live in WSL."""
    options = [['iperf3']] if shutil.which('iperf3') else []
    if sys.platform == 'win32':
        options.append(['wsl.exe', '--exec', 'iperf3'])
    for command in options:
        try:
            result = run([*command, '--version'], stdin=subprocess.DEVNULL, capture_output=True, timeout=60)
        except (OSError, subprocess.TimeoutExpired):
            continue
        version = re.search(rb'iperf (\d[\w.+-]*)', result.stdout)
        if result.returncode == 0 and version:
            return command, version[1].decode()
    raise ToolError('iperf3 was not found. In WSL Ubuntu, install it with: sudo apt install iperf3')


def route_interface(server, run=subprocess.run):
    """The Windows network connection that traffic to the server would use, or '' if unknown."""
    shell = w.find_powershell()
    address = str(ipaddress.ip_address(server))  # Digits only from here, so it is safe in a command.
    if not shell:
        return ''
    script = f'(Find-NetRoute -RemoteIPAddress {address} -ErrorAction Stop | Select-Object -First 1).InterfaceAlias'
    try:
        result = run([shell, '-NoProfile', '-NonInteractive', '-Command', script],
                     stdin=subprocess.DEVNULL, capture_output=True, timeout=w.TIMEOUT_S)
    except (OSError, subprocess.TimeoutExpired):
        return ''
    return w.decode(result.stdout).strip() if result.returncode == 0 else ''


def read_result(text, duration, direction):
    """(receiver Mbps, '') from iperf3 JSON, or ('', reason) when it is not a complete valid test."""
    try:
        data = json.loads(text)
    except ValueError:
        return '', 'iperf3 did not return readable results'
    if data.get('error'):
        return '', f"iperf3: {data['error'].split(':')[0].strip()}"
    try:
        received = data['end']['sum_received']
        speed, seconds = received['bits_per_second'] / 1_000_000, received['seconds']
        reverse = bool(data['start']['test_start']['reverse'])
    except (KeyError, TypeError):
        return '', 'iperf3 results have no receiver total'
    if reverse != (direction == 'download'):
        return '', 'iperf3 ran in the other direction'
    if seconds < duration * 0.9:
        return '', f'the test ended after {seconds:.0f} of {duration} s'
    return (f'{speed:.3f}', '') if speed > 0 else ('', 'no data was received')


def connected_wifi(netsh, run=subprocess.run):
    """The name Windows gives the one connected Wi-Fi interface, checked before anything is saved."""
    try:
        result = run([netsh, *w.INTERFACE_COMMAND], stdin=subprocess.DEVNULL, capture_output=True, timeout=w.TIMEOUT_S)
        names = [i['interface'] for i in w.parse_interfaces(w.decode(result.stdout)) if i['state'].lower() == 'connected']
    except (OSError, subprocess.TimeoutExpired, w.UnsupportedFormat):
        names = []
    if len(names) != 1:
        raise ToolError('Connect to exactly one Wi-Fi network first')
    return names[0]


class MeasurementSession(w.Session):
    TABLES = (*w.Session.TABLES, 'measurements')

    @classmethod
    def resume(cls, folder, netsh, run=subprocess.run):
        """Continue an earlier session at another position."""
        session = cls.__new__(cls)
        session.folder = Path(folder).resolve()
        session.id, session.netsh, session.run, session.refresh = session.folder.name, netsh, run, None
        if not (session.folder / 'sessions.csv').is_file():
            raise ToolError(f'{folder} is not a session folder')
        session.headers = {}
        for name in cls.TABLES:
            session.add_table(name)
        return session

    def details(self):
        with open(self.folder / 'sessions.csv', encoding='utf-8', newline='') as file:
            rows = list(csv.DictReader(file))
        if len(rows) != 1:
            raise ToolError('sessions.csv should have exactly one row')
        return rows[0]

    def connection(self, related_id):
        """The one connected Wi-Fi link: (reading, UTC time, raw file, monotonic time), reading None if unusable."""
        output = self.command('interface', related_id, w.INTERFACE_COMMAND)
        moment = time.monotonic()
        if not output:
            return None, '', '', moment
        text, raw, observed, code = output
        try:
            links = [i for i in w.parse_interfaces(text) if i['state'].lower() == 'connected']
        except w.UnsupportedFormat as error:
            self.unreadable('interface', related_id, output, error)
            return None, observed, raw, moment
        usable = len(links) == 1 and links[0]['bssid'] and links[0]['signal_percent']
        self.event('interface', related_id, 'ok', observed, code,
                   f"signal {links[0]['signal_percent']}%" if usable else f'{len(links)} connected Wi-Fi links', raw)
        return (links[0] if usable else None), observed, raw, moment

    def start(self, args, iperf_version):
        link, observed, _, _ = self.connection(f'{self.id}-start')
        if not link:
            raise ToolError('Connect to exactly one Wi-Fi network first')
        self.append('sessions', [{
            'session_id': self.id, 'started_at_utc': observed, 'location_label': args.location,
            'client_adapter': link['adapter'], 'client_os': platform.platform(), 'ap_bssid': link['bssid'],
            'band_ghz': link['band_ghz'], 'channel': link['channel'], 'channel_width_mhz': args.channel_width,
            'server_ip': args.server, 'client_iperf_version': iperf_version,
            'server_iperf_version': args.server_version, 'notes': args.notes}])
        return link

    def iperf(self, run_id, command, timeout):
        """Run iperf3 and keep its exact output. Returns (text, exit code, failure reason, raw path)."""
        path = self.folder / 'raw' / f'{run_id}-iperf.json'
        try:
            result = self.run(command, stdin=subprocess.DEVNULL, capture_output=True, timeout=timeout)
        except subprocess.TimeoutExpired as error:
            path.write_bytes(error.stdout or b'')
            return '', '', f'iperf3 did not finish within {timeout} s', self.relative(path)
        except OSError as error:
            return '', '', f'iperf3 could not start: {error.strerror}', ''
        path.write_bytes(result.stdout)
        if result.stderr:
            path.with_suffix('.stderr.txt').write_bytes(result.stderr)
        return result.stdout.decode('utf-8', 'replace'), result.returncode, '', self.relative(path)

    @staticmethod
    def relative(path):
        try:
            return path.relative_to(w.PROJECT).as_posix()
        except ValueError:
            return path.as_posix()

    def measure(self, args, iperf, target, excluded_because=''):
        """One test with its signal readings. Always writes exactly one measurements row."""
        run_id = f"run-{datetime.now(timezone.utc):%Y%m%dT%H%M%SZ}-{uuid.uuid4().hex[:6]}"
        command = [*iperf, '-c', args.server, '-p', str(args.port), '-t', str(args.duration), '-J',
                   '--connect-timeout', '5000', *(['-R'] if args.direction == 'download' else [])]
        before, before_at, before_raw, before_time = self.connection(f'{run_id}-before')
        started, start_time = w.utc_now(), time.monotonic()
        interrupted = False
        try:
            text, code, failure, iperf_raw = self.iperf(run_id, command, args.duration + 30)
        except KeyboardInterrupt:
            text, code, failure, iperf_raw, interrupted = '', '', 'stopped by the user', '', True
        ended, end_time = w.utc_now(), time.monotonic()
        after, after_at, after_raw, after_time = self.connection(f'{run_id}-after')

        speed = ''
        if not failure:
            speed, failure = read_result(text, args.duration, args.direction)
            if not failure and code:
                speed, failure = '', f'iperf3 exit code {code}'
        problems = [excluded_because] if excluded_because else []
        if not before or not after:
            problems.append('a signal reading failed')
        elif {before['bssid'], after['bssid']} != {target}:
            problems.append("connected to a different access point than the session's")
        for gap, side in ((start_time - before_time, 'before'), (after_time - end_time, 'after')):
            if gap > PAIRING_LIMIT_S:
                problems.append(f'the reading {side} was {gap:.1f} s away')
        status = 'failed' if failure else 'excluded' if problems else 'ok'
        reason = failure or '; '.join(problems)
        before, after = before or {}, after or {}
        self.append('measurements', [{
            'run_id': run_id, 'session_id': self.id, 'started_at_utc': started, 'ended_at_utc': ended,
            'distance_m': f'{args.distance:g}', 'direction': args.direction, 'duration_s': args.duration,
            'bssid_before': before.get('bssid', ''), 'bssid_after': after.get('bssid', ''),
            'signal_before_at_utc': before_at, 'signal_after_at_utc': after_at,
            'signal_before_percent': before.get('signal_percent', ''), 'signal_after_percent': after.get('signal_percent', ''),
            'rx_link_mbps': before.get('rx_link_mbps', ''), 'tx_link_mbps': before.get('tx_link_mbps', ''),
            'throughput_mbps': speed, 'status': status, 'reason': reason, 'iperf_json_file': iperf_raw,
            'interface_before_file': before_raw, 'interface_after_file': after_raw, 'notes': args.notes}])
        # The command is kept too, as the protocol asks.
        self.event('iperf', run_id, 'failed' if failure else 'ok', started, code, f"{reason or 'ok'} | {' '.join(command)}", iperf_raw)
        if interrupted:
            raise KeyboardInterrupt
        return {'status': status, 'reason': reason, 'speed': speed, 'before': before.get('signal_percent', ''),
                'after': after.get('signal_percent', '')}


def check_route(server, wifi_name, self_test, route=route_interface):
    """Refuse a test that would not cross the Wi-Fi. Returns the reason to exclude rows, if any."""
    if self_test:
        return 'self-test: not a measurement'
    used = route(server)
    if not used:
        raise ToolError('Could not confirm that traffic to the server uses Wi-Fi')
    if used != wifi_name:
        raise ToolError(f'Traffic to {server} would use "{used}", not "{wifi_name}". The server must be another '
                        'computer on this network, and other connections such as Ethernet should be off')
    return ''


def main(argv=None):
    parser = argparse.ArgumentParser(description='Measure Wi-Fi throughput with iperf3 and matching signal readings.')
    parser.add_argument('--server', required=True, help='IPv4 address of the wired computer running "iperf3 -s"')
    parser.add_argument('--distance', type=float, required=True, help='metres from the laptop to the router')
    parser.add_argument('--direction', choices=('upload', 'download'), default='upload', help='upload is laptop to server (default)')
    parser.add_argument('--repeats', type=int, default=3, help='tests at this position (default 3)')
    parser.add_argument('--duration', type=int, default=20, help='seconds per test (default 20)')
    parser.add_argument('--pause', type=float, default=5, help='seconds between tests (default 5)')
    parser.add_argument('--port', type=int, default=5201)
    parser.add_argument('--session', type=Path, help='continue this session folder instead of starting a new one')
    parser.add_argument('--location', default='', help='your own label for this place')
    parser.add_argument('--channel-width', default='', help='router channel width in MHz, if you know it')
    parser.add_argument('--server-version', default='', help='iperf3 version on the server')
    parser.add_argument('--notes', default='', help='obstacles, movement or other remarks')
    parser.add_argument('--output', type=Path, default=w.PROJECT / 'data/raw', help='where new session folders are created')
    parser.add_argument('--self-test', action='store_true', help='check the tool against this computer; rows are excluded')
    args = parser.parse_args(argv)
    try:
        ipaddress.IPv4Address(args.server)
    except ValueError:
        parser.error('--server must be an IPv4 address such as 192.168.1.10')
    if not 0 < args.distance < 1000 or args.repeats < 1 or args.duration < 1 or args.pause < 0 or not 0 < args.port < 65536:
        parser.error('check --distance, --repeats, --duration, --pause and --port')
    netsh = w.find_netsh()
    if not netsh:
        print('netsh.exe was not found. Run this on Windows, or in WSL on Windows.', file=sys.stderr)
        return 2
    try:
        excluded = check_route(args.server, connected_wifi(netsh), args.self_test)
        iperf, version = find_iperf()
        if args.session:
            session = MeasurementSession.resume(args.session, netsh)
            details = session.details()
            if details['server_ip'] != args.server:
                raise ToolError('This session used another server. Start a new session')
            link = session.connection(f'{session.id}-resume-{uuid.uuid4().hex[:4]}')[0]
            if not link or link['bssid'] != details['ap_bssid']:
                raise ToolError("Not connected to this session's access point. Reconnect, or start a new session")
        else:
            session = MeasurementSession(args.output.resolve(), netsh)
            link = session.start(args, version)
    except ToolError as error:
        print(error, file=sys.stderr)
        return 2

    print(f'Session {session.id}\n{args.distance:g} m, {args.direction}, {args.repeats} tests of {args.duration} s')
    results = []
    try:
        for number in range(1, args.repeats + 1):
            result = session.measure(args, iperf, link['bssid'], excluded)
            results.append(result)
            speed = f"{float(result['speed']):.1f} Mbps" if result['speed'] else 'no result'
            print(f"  {number}/{args.repeats}: {speed}, signal {result['before'] or '?'}% then {result['after'] or '?'}%, "
                  f"{result['status']}{': ' + result['reason'] if result['reason'] else ''}", flush=True)
            if number < args.repeats:
                time.sleep(args.pause)
    except KeyboardInterrupt:
        print('Stopped. Everything recorded so far is saved.')
    good = [float(r['speed']) for r in results if r['status'] == 'ok']
    print(f'{len(good)} of {len(results)} finished tests are valid' + (f', median {statistics.median(good):.1f} Mbps' if good else ''))
    shown = MeasurementSession.relative(session.folder)
    print(f'Next position: python scripts/measure_throughput.py --server {args.server} --distance METRES --session "{shown}"')
    return 0 if good or (args.self_test and results and all(r['speed'] for r in results)) else 1


if __name__ == '__main__':
    sys.exit(main())
