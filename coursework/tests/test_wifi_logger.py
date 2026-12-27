"""Run from the coursework folder: python -m unittest discover -s tests

All network names and addresses here are invented.
"""
import csv
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'scripts'))
import wifi_logger as w  # noqa: E402

NETWORKS = '''
Interface name : Wi-Fi
There are 3 networks currently visible.

SSID 1 : Cafe: upstairs
    Network type            : Infrastructure
    Authentication          : WPA2-Personal
    Encryption              : CCMP
    BSSID 1                 : 02:00:00:00:00:0A
         Signal             : 81%
         Radio type         : 802.11n
         Band               : 2.4 GHz
         Channel            : 6
         Bss Load:
             Connected Stations:         0
             Channel Utilization:        5 (1 %)
             Medium Available Capacity:  31250 (1000000 us/s)
         Basic rates (Mbps) : 1 2 5.5 11
    BSSID 2                 : 02:00:00:00:00:0b
         Signal             : 50%
         Radio type         : 802.11ac
         Band               : 5 GHz
         Channel            : 36

SSID 2 :
    Network type            : Infrastructure
    BSSID 1                 : 02:00:00:00:00:0c
         Signal             : 0%
         Radio type         : 802.11ax
         Channel            : 1

SSID 3 : Café ☕
    BSSID 1                 : 02:00:00:00:00:0d
         Signal             : 100%
         Radio type         : 802.11ax
         Band               : 6 GHz
         Channel            : 5
'''
CONNECTED = '''
There is 1 interface on the system:

    Name                   : Wi-Fi
    Description            : Example Adapter
    Physical address       : 02:00:00:00:00:01
    State                  : connected
    SSID                   : Cafe: upstairs
    AP BSSID               : 02:00:00:00:00:0B
    Band                   : 5 GHz
    Channel                : 36
    Radio type             : 802.11ac
    Receive rate (Mbps)    : 702
    Transmit rate (Mbps)   : 866.7
    Signal                 : 88%
    Profile                : Cafe: upstairs
'''
DISCONNECTED = '''
There is 1 interface on the system:

    Name                   : Wi-Fi
    Description            : Example Adapter
    State                  : disconnected
    Radio status           : Hardware On
                             Software On
'''
EMPTY = '\nInterface name : Wi-Fi\nThere are 0 networks currently visible.\n'
DENIED = ('Network shell commands need location permission to access WLAN information.\n'
          'The function call returned error 5:\nAccess is denied.\n')
GERMAN = '\nSchnittstellenname : WLAN\nMomentan sind 2 Netzwerke sichtbar.\n\nSSID 1 : Beispiel\n    Signal : 80%\n'


class ParseNetworks(unittest.TestCase):
    def test_several_access_points(self):
        rows, duplicates = w.parse_networks(NETWORKS)
        self.assertEqual(duplicates, 0)
        self.assertEqual([r['bssid'][-2:] for r in rows], ['0a', '0b', '0c', '0d'])
        self.assertEqual(rows[0], {'interface': 'Wi-Fi', 'ssid': 'Cafe: upstairs', 'bssid': '02:00:00:00:00:0a',
                                   'signal_percent': '81', 'channel': '6', 'band_ghz': '2.4', 'radio_type': '802.11n'})
        self.assertEqual(rows[1]['ssid'], 'Cafe: upstairs')

    def test_hidden_name_zero_signal_and_unknown_band(self):
        hidden = w.parse_networks(NETWORKS)[0][2]
        self.assertEqual((hidden['ssid'], hidden['signal_percent'], hidden['channel']), ('', '0', '1'))
        self.assertEqual(hidden['band_ghz'], '', 'the band must not be guessed from the channel')

    def test_repeated_access_point_is_recorded_once(self):
        again = '    BSSID 3                 : 02:00:00:00:00:0A\n         Signal             : 10%\n'
        rows, duplicates = w.parse_networks(NETWORKS.replace('\nSSID 2 :', again + '\nSSID 2 :'))
        self.assertEqual((len(rows), duplicates, rows[0]['signal_percent']), (4, 1, '81'))

    def test_same_access_point_on_two_adapters_is_kept(self):
        rows, duplicates = w.parse_networks(NETWORKS + NETWORKS.replace(': Wi-Fi', ': Wi-Fi 2'))
        self.assertEqual((len(rows), duplicates), (8, 0))

    def test_empty_is_not_an_error(self):
        self.assertEqual(w.parse_networks(EMPTY), ([], 0))

    def test_impossible_values_become_blank(self):
        row = w.parse_networks(NETWORKS.replace('81%', '181%').replace(': 6\n', ': ?\n'))[0][0]
        self.assertEqual((row['signal_percent'], row['channel']), ('', ''))

    def test_unknown_layouts_are_rejected(self):
        for text in ('', GERMAN, DENIED, '\nInterface name : Wi-Fi\nThere are 2 networks currently visible.\n',
                     NETWORKS.replace('02:00:00:00:00:0A', 'unknown')):
            with self.subTest(text=text[:30]), self.assertRaises(w.UnsupportedFormat):
                w.parse_networks(text)


class ParseInterfaces(unittest.TestCase):
    def test_connected(self):
        found = w.parse_interfaces(CONNECTED)
        self.assertEqual(len(found), 1)
        self.assertEqual(found[0], {
            'interface': 'Wi-Fi', 'adapter': 'Example Adapter', 'state': 'connected', 'ssid': 'Cafe: upstairs',
            'bssid': '02:00:00:00:00:0b', 'band_ghz': '5', 'channel': '36', 'radio_type': '802.11ac',
            'rx_link_mbps': '702', 'tx_link_mbps': '866.7', 'signal_percent': '88'})

    def test_disconnected_has_blanks_not_zeros(self):
        found = w.parse_interfaces(DISCONNECTED)[0]
        self.assertEqual((found['state'], found['signal_percent'], found['bssid']), ('disconnected', '', ''))


class Recording(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)

    def session(self, networks, interfaces=CONNECTED, code=0, **options):
        def run(command, **_):
            answer = interfaces if 'interfaces' in command else networks
            if isinstance(answer, BaseException):
                raise answer
            return SimpleNamespace(stdout=answer.encode(), stderr=b'', returncode=code if 'networks' in command else 0)
        return w.Session(self.root, 'netsh', run, **options)

    def rows(self, session, name):
        with open(session.folder / f'{name}.csv', encoding='utf-8', newline='') as file:
            return list(csv.DictReader(file))

    def scan_event(self, session):
        return next(e for e in self.rows(session, 'events') if e['operation'] == 'scan')

    def test_success_keeps_exact_output_and_matching_ids(self):
        session = self.session(NETWORKS)
        self.assertEqual(session.scan(), ('ok', 4))
        rows, event = self.rows(session, 'scans'), self.scan_event(session)
        self.assertEqual({r['scan_id'] for r in rows}, {event['related_id']})
        self.assertEqual({r['session_id'] for r in rows}, {session.id})
        self.assertEqual(rows[3]['ssid'], 'Café ☕')
        self.assertRegex(rows[0]['observed_at_utc'], r'^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$')
        self.assertEqual(Path(event['raw_output_file']).read_bytes(), NETWORKS.encode())
        self.assertIn('band_ghz missing in 1', event['message'])

    def test_problems_make_events_and_no_rows(self):
        cases = {'empty': (EMPTY, 0, 'empty'), 'denied': (DENIED, 1, 'failed'), 'denied, code 0': (DENIED, 0, 'failed'),
                 'other language': (GERMAN, 0, 'unsupported_format'), 'crash': ('boom', 7, 'failed'),
                 'timeout': (subprocess.TimeoutExpired('netsh', 20), 0, 'failed'),
                 'cannot start': (OSError(2, 'missing'), 0, 'failed')}
        for name, (output, code, status) in cases.items():
            with self.subTest(name):
                session = self.session(output, code=code)
                self.assertEqual(session.scan(), (status, 0))
                self.assertEqual(self.rows(session, 'scans'), [])
                self.assertEqual(self.scan_event(session)['status'], status)

    def test_fresh_scan_is_requested_and_recorded(self):
        for accepted, wait, text in ((True, w.REFRESH_WAIT_S, 'fresh scan requested'), (False, 0, 'fresh scan refused')):
            with self.subTest(accepted=accepted):
                waits = []
                session = self.session(NETWORKS, refresh=lambda: accepted, sleep=waits.append)
                self.assertEqual(session.scan(), ('ok', 4))
                self.assertEqual(waits, [wait])
                self.assertIn(text, self.scan_event(session)['message'])

    def test_session_row(self):
        session = self.session(NETWORKS)
        session.describe('desk, by window', 'door closed')
        row = self.rows(session, 'sessions')[0]
        self.assertEqual((row['location_label'], row['ap_bssid'], row['band_ghz'], row['channel_width_mhz']),
                         ('desk, by window', '02:00:00:00:00:0b', '5', ''))

    def test_schedule_does_not_drift_and_ctrl_c_is_clean(self):
        session, now, waits = self.session(NETWORKS), [0.0], []

        def slow_scan(seconds=iter([2, 130, 1])):
            now[0] += next(seconds)
            return 'ok', 1

        def sleep(seconds):
            waits.append(seconds)
            now[0] += seconds
            if len(waits) == 3:
                raise KeyboardInterrupt
        session.scan = slow_scan
        self.assertEqual(w.collect(session, 0, 60, lambda: now[0], sleep), {'ok': 3})
        self.assertEqual(waits, [58, 50, 59])


if __name__ == '__main__':
    unittest.main()
