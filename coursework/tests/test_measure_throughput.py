"""Run from the coursework folder: python -m unittest discover -s tests

All network names and addresses here are invented.
"""
import csv
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'scripts'))
import measure_throughput as m  # noqa: E402

AP, OTHER = '02:00:00:00:00:01', '02:00:00:00:00:02'


def interface(bssid=AP, signal='80', state='connected', name='Wi-Fi'):
    text = f'\n    Name : {name}\n    Description : Example Adapter\n    State : {state}\n'
    if state == 'connected':
        text += (f'    SSID : Home\n    AP BSSID : {bssid}\n    Band : 5 GHz\n    Channel : 44\n'
                 f'    Receive rate (Mbps) : 400\n    Transmit rate (Mbps) : 300\n    Signal : {signal}%\n')
    return text


def iperf(bits=20_000_000, seconds=20.0, reverse=0, error=None):
    if error:
        return json.dumps({'start': {}, 'end': {}, 'error': error})
    return json.dumps({'start': {'test_start': {'reverse': reverse}},
                       'end': {'sum_sent': {'bits_per_second': 99e9, 'seconds': seconds},
                               'sum_received': {'bits_per_second': bits, 'seconds': seconds}}})


class ReadResult(unittest.TestCase):
    def test_uses_the_receiver_total(self):
        self.assertEqual(m.read_result(iperf(23_456_789), 20, 'upload'), ('23.457', ''))
        self.assertEqual(m.read_result(iperf(reverse=1), 20, 'download'), ('20.000', ''))

    def test_problems_never_become_a_number(self):
        cases = {'error': iperf(error='unable to connect to server - x: refused'), 'not JSON': 'oops', 'empty': '',
                 'no totals': '{"start": {}, "end": {}}', 'short': iperf(seconds=9), 'nothing received': iperf(0),
                 'wrong direction': iperf(reverse=1)}
        for name, text in cases.items():
            with self.subTest(name):
                speed, reason = m.read_result(text, 20, 'upload')
                self.assertEqual(speed, '')
                self.assertTrue(reason)


class Route(unittest.TestCase):
    def test_only_the_wifi_route_is_accepted(self):
        self.assertEqual(m.check_route('192.0.2.1', 'Wi-Fi', False, lambda _: 'Wi-Fi'), '')
        for used in ('Ethernet', 'Loopback Pseudo-Interface 1', ''):
            with self.subTest(used), self.assertRaises(m.ToolError):
                m.check_route('192.0.2.1', 'Wi-Fi', False, lambda _, used=used: used)

    def test_self_test_is_always_excluded(self):
        self.assertIn('not a measurement', m.check_route('127.0.0.1', 'Wi-Fi', True, lambda _: 'Loopback'))


class Measuring(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.args = SimpleNamespace(server='192.0.2.10', port=5201, duration=20, direction='upload', distance=3.0,
                                    location='desk', channel_width='80', server_version='3.16', notes='door open')
        self.commands = []

    def session(self, readings=None, result=None, code=0):
        readings = iter(readings or [])

        def run(command, **_):
            self.commands.append(command)
            answer = result if 'iperf3' in command else next(readings, interface())
            if isinstance(answer, BaseException):
                raise answer
            return SimpleNamespace(stdout=(iperf() if answer is None else answer).encode(), stderr=b'',
                                   returncode=code if 'iperf3' in command else 0)
        return m.MeasurementSession(self.root, 'netsh', run)

    def rows(self, session, name='measurements'):
        with open(session.folder / f'{name}.csv', encoding='utf-8', newline='') as file:
            return list(csv.DictReader(file))

    def measure(self, session, excluded=''):
        session.measure(self.args, ['iperf3'], AP, excluded)
        rows = self.rows(session)
        self.assertEqual(len(rows), 1, 'every test must leave exactly one row')
        return rows[0]

    def test_valid_test(self):
        session = self.session([interface(signal='81'), interface(signal='78')])
        row = self.measure(session)
        self.assertEqual((row['status'], row['reason'], row['throughput_mbps']), ('ok', '', '20.000'))
        self.assertEqual((row['signal_before_percent'], row['signal_after_percent']), ('81', '78'))
        self.assertEqual((row['rx_link_mbps'], row['tx_link_mbps'], row['distance_m']), ('400', '300', '3'))
        self.assertEqual(json.loads(Path(row['iperf_json_file']).read_text()), json.loads(iperf()))
        self.assertIn('AP BSSID', Path(row['interface_before_file']).read_text())
        event = next(e for e in self.rows(session, 'events') if e['operation'] == 'iperf')
        self.assertEqual(event['related_id'], row['run_id'])
        self.assertIn('-c 192.0.2.10 -p 5201 -t 20 -J', event['message'])
        self.assertNotIn('-R', self.commands[1])

    def test_download_uses_reverse_mode(self):
        self.args.direction = 'download'
        row = self.measure(self.session(result=iperf(reverse=1)))
        self.assertIn('-R', self.commands[1])
        self.assertEqual((row['direction'], row['status']), ('download', 'ok'))

    def test_failures_have_no_throughput(self):
        cases = {'refused': (iperf(error='unable to connect'), 1), 'bad exit': (None, 1),
                 'timeout': (subprocess.TimeoutExpired('iperf3', 50), 0), 'missing': (OSError(2, 'missing'), 0)}
        for name, (result, code) in cases.items():
            with self.subTest(name):
                row = self.measure(self.session(result=result, code=code))
                self.assertEqual((row['status'], row['throughput_mbps']), ('failed', ''))
                self.assertTrue(row['reason'])

    def test_unreliable_pairing_is_excluded_but_kept(self):
        cases = {'moved before': [interface(OTHER)], 'moved after': [interface(), interface(OTHER)],
                 'dropped': [interface(), interface(state='disconnected')], 'unreadable': ['Name : WLAN'],
                 'two adapters': [interface() + interface(name='Wi-Fi 2')]}
        for name, readings in cases.items():
            with self.subTest(name):
                row = self.measure(self.session(readings))
                self.assertEqual((row['status'], row['throughput_mbps']), ('excluded', '20.000'))
                self.assertTrue(row['reason'])

    def test_a_reading_too_far_from_the_test_is_excluded(self):
        with mock.patch.object(m.time, 'monotonic', side_effect=[0, 6, 26, 27]):
            row = self.measure(self.session())
        self.assertEqual((row['status'], row['reason']), ('excluded', 'the reading before was 6.0 s away'))

    def test_self_test_row_is_excluded(self):
        self.assertEqual(self.measure(self.session(), 'self-test: not a measurement')['status'], 'excluded')

    def test_ctrl_c_records_the_unfinished_test(self):
        session = self.session(result=KeyboardInterrupt())
        with self.assertRaises(KeyboardInterrupt):
            session.measure(self.args, ['iperf3'], AP)
        row = self.rows(session)[0]
        self.assertEqual((row['status'], row['reason'], row['throughput_mbps']), ('failed', 'stopped by the user', ''))

    def test_a_session_continues_at_the_next_position(self):
        first = self.session()
        first.start(self.args, '3.20')
        first.measure(self.args, ['iperf3'], AP)
        again = m.MeasurementSession.resume(first.folder, 'netsh', first.run)
        self.args.distance = 5.5
        again.measure(self.args, ['iperf3'], again.details()['ap_bssid'])
        rows = self.rows(first)
        self.assertEqual([r['distance_m'] for r in rows], ['3', '5.5'])
        self.assertEqual({r['session_id'] for r in rows}, {first.id})
        self.assertEqual(len({r['run_id'] for r in rows}), 2)
        details = again.details()
        self.assertEqual((details['ap_bssid'], details['server_ip'], details['channel'], details['client_iperf_version']),
                         (AP, '192.0.2.10', '44', '3.20'))

    def test_a_wrong_folder_is_refused_and_left_alone(self):
        with self.assertRaises(m.ToolError):
            m.MeasurementSession.resume(self.root, 'netsh')
        self.assertEqual(list(self.root.iterdir()), [])


if __name__ == '__main__':
    unittest.main()
