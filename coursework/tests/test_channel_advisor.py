"""Run from the coursework folder: python -m unittest discover -s tests

All network names and addresses here are invented.
"""
import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'scripts'))
import channel_advisor as a  # noqa: E402
import wifi_logger as w  # noqa: E402

HOME5, HOME24 = '02:00:00:00:00:05', '02:00:00:00:00:24'


def ap(channel, bssid='02:00:00:00:00:01', band='2.4', ssid='Neighbour', interface='Wi-Fi'):
    return {'interface': interface, 'ssid': ssid, 'bssid': bssid, 'band_ghz': band, 'channel': str(channel)}


def recording(*scans, connected='', rejected=0, location=''):
    rows = [{**point, 'scan_id': f'scan{i}'} for i, points in enumerate(scans) for point in points]
    return {'session': {'ap_bssid': connected, 'location_label': location}, 'rejected': rejected,
            'fresh': [f'scan{i}' for i in range(len(scans))], 'rows': rows}


def means(result):
    return [round(result['scores'][c]['mean'], 6) for c in a.CANDIDATES]


class Scoring(unittest.TestCase):
    def test_same_and_adjacent_channels(self):
        self.assertEqual(means(a.advise([recording([ap(6)])])), [0, 1, 0])
        self.assertEqual(means(a.advise([recording([ap(3)])])), [0.6, 0.4, 0])
        self.assertEqual(means(a.advise([recording([ap(13)])])), [0, 0, 0.6])

    def test_adds_within_a_scan_and_averages_across_scans(self):
        two = [ap(1, '02:00:00:00:00:01'), ap(1, '02:00:00:00:00:02')]
        result = a.advise([recording(two, [ap(11)])], min_scans=2)
        self.assertEqual(means(result), [1, 0, 0.5])
        self.assertEqual((result['lowest'], result['status']), ([6], 'ok'))
        self.assertEqual([s['lowest_in_scans'] for s in result['scores'].values()], [1, 2, 1])

    def test_repeated_access_point_counts_once(self):
        self.assertEqual(means(a.advise([recording([ap(1), ap(1)])])), [1, 0, 0])

    def test_ties_are_reported_together(self):
        result = a.advise([recording([ap(6)])], min_scans=1)
        self.assertEqual(result['lowest'], [1, 11])
        self.assertIn('Tie between channels 1 and 11', a.describe(result))

    def test_other_and_unknown_bands_are_left_out(self):
        result = a.advise([recording([ap(6), ap(36, '02:00:00:00:00:02', '5'), ap(1, '02:00:00:00:00:03', '')])])
        self.assertEqual((means(result), result['unknown_band_rows'], result['access_points']), ([0, 1, 0], 1, 1))

    def test_unusable_channels_are_counted_not_scored(self):
        result = a.advise([recording([ap(6), ap('', '02:00:00:00:00:02'), ap(40, '02:00:00:00:00:03')])])
        self.assertEqual((means(result), result['bad_channel_rows']), ([0, 1, 0], 2))


class Evidence(unittest.TestCase):
    def test_nothing_seen_is_not_a_winner(self):
        for name, scans in {'no scans': [], 'empty scans': [[]] * 20, 'only 5 GHz': [[ap(36, band='5')]] * 20}.items():
            with self.subTest(name):
                result = a.advise([recording(*scans)])
                self.assertEqual((result['status'], result['lowest']), ('insufficient', []))
                self.assertIn('Not enough evidence', a.describe(result))

    def test_too_few_scans_shows_scores_without_advice(self):
        text = a.describe(a.advise([recording(*[[ap(6)]] * 9)]))
        self.assertIn('only 9 usable scans', text)
        self.assertNotIn('least estimated overlap', text)

    def test_mixed_locations_are_flagged(self):
        both = [recording(*[[ap(6)]] * 10, location='desk'), recording(*[[ap(1)]] * 10, location='hall')]
        self.assertIn('mixes locations (desk, hall)', a.describe(a.advise(both)))


class OwnRouter(unittest.TestCase):
    scans = [[ap(44, HOME5, '5', 'Home'), ap(1, HOME24, ssid='Home'), ap(11)]] * 10

    def test_own_second_radio_is_flagged_then_excluded(self):
        counted = a.advise([recording(*self.scans, connected=HOME5)])
        self.assertEqual((means(counted), counted['lowest']), ([1, 0, 1], [6]))
        self.assertIn('--exclude-own-name', a.describe(counted))
        left_out = a.advise([recording(*self.scans, connected=HOME5)], exclude_own_name=True)
        self.assertEqual((means(left_out), left_out['lowest']), ([0, 0, 1], [1, 6]))
        self.assertNotIn('--exclude-own-name', a.describe(left_out))

    def test_connected_and_named_access_points_are_excluded(self):
        self.assertEqual(means(a.advise([recording(*self.scans, connected=HOME24)])), [0, 0, 1])
        self.assertEqual(means(a.advise([recording(*self.scans)], exclude=[HOME24.upper().replace(':', '-')])), [0, 0, 1])

    def test_hidden_networks_are_not_treated_as_our_own(self):
        scans = [[ap(44, HOME5, '5', ''), ap(1, HOME24, ssid='')]] * 10
        self.assertEqual(means(a.advise([recording(*scans, connected=HOME5)], exclude_own_name=True)), [1, 0, 0])


class WithRealLoggerFiles(unittest.TestCase):
    def test_reads_what_the_logger_writes_and_ignores_saved_lists(self):
        listing = ('\nInterface name : Wi-Fi\nThere are 1 networks currently visible.\n\nSSID 1 : Neighbour\n'
                   '    BSSID 1 : 02:00:00:00:00:01\n         Signal : 50%\n         Radio type : 802.11n\n'
                   '         Band : 2.4 GHz\n         Channel : 6\n')

        def run(command, **_):
            text = listing if 'networks' in command else '\n    Name : Wi-Fi\n    State : disconnected\n'
            return SimpleNamespace(stdout=text.encode(), stderr=b'', returncode=0)
        with tempfile.TemporaryDirectory() as root:
            session = w.Session(Path(root), 'netsh', run, refresh=lambda: True, sleep=lambda _: None)
            session.describe('desk', '')
            session.scan()
            session.scan()
            session.refresh = lambda: False
            session.scan()
            output = io.StringIO()
            with contextlib.redirect_stdout(output):
                code = a.main([str(session.folder), '--min-scans', '2', '--json'])
        result = json.loads(output.getvalue())
        self.assertEqual((code, result['scans'], result['rejected_scans'], result['lowest']), (0, 2, 1, [1, 11]))


if __name__ == '__main__':
    unittest.main()
