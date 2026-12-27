"""Run from the coursework folder: python -m unittest discover -s tests

All measurements here are invented to test the method. They are not results.
"""
import contextlib
import csv
import io
import json
import random
import sys
import tempfile
import unittest
from pathlib import Path

PROJECT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT / 'scripts'))
try:
    import train_model as t
except ModuleNotFoundError as error:
    raise unittest.SkipTest(f'{error.name} is not installed; see requirements.txt') from None


def columns(name):
    return (PROJECT / f'data/templates/{name}.csv').read_text(encoding='utf-8').splitlines()[0].split(',')


class Model(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)

    def write(self, folder, name, rows):
        with open(folder / f'{name}.csv', 'w', encoding='utf-8', newline='') as file:
            writer = csv.DictWriter(file, columns(name))
            writer.writeheader()
            writer.writerows(rows)

    def session(self, number, tests, **settings):
        """tests: (signal, speed) pairs, or full dictionaries."""
        folder = self.root / f's-{number}'
        folder.mkdir()
        self.write(folder, 'sessions', [{'session_id': folder.name, 'started_at_utc': f'2026-01-{number:02}T09:00:00Z',
                                         'ap_bssid': '02:00:00:00:00:01', 'band_ghz': '5', 'channel': '44',
                                         'server_ip': '192.0.2.10', **settings}])
        self.write(folder, 'measurements', [
            {'run_id': f'run-{number}-{i}', 'session_id': folder.name, 'distance_m': '3', 'direction': 'upload', 'status': 'ok',
             **(x if isinstance(x, dict) else {t.FEATURE: x[0], t.TARGET: x[1]})} for i, x in enumerate(tests)])
        return folder

    def run_tool(self, *arguments):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = t.main([*map(str, arguments), '--output', str(self.root / 'out')])
        return code, out.getvalue() + err.getvalue()

    def result(self):
        return json.loads((self.root / 'out/results.json').read_text(encoding='utf-8'))

    LINE = [(s, 2 * s) for s in (40, 50, 60, 70, 80)]

    def test_a_perfect_relationship_is_found(self):
        code, text = self.run_tool(*[self.session(n, self.LINE) for n in (1, 2, 3)])
        result = self.result()
        self.assertEqual((code, result['status'], result['model_better']), (0, 'evaluated', True))
        self.assertAlmostEqual(result['model_mae_mbps'], 0, places=6)
        self.assertAlmostEqual(result['baseline_mae_mbps'], 24, places=6)  # Average 120: errors 40, 20, 0, 20, 40.
        self.assertAlmostEqual(result['line_on_all_tests']['mbps_per_signal_point'], 2, places=6)
        self.assertIn('limited evidence', text)
        for name in ('predictions.csv', 'signal-and-throughput.png', 'measured-and-predicted.png'):
            self.assertGreater((self.root / 'out' / name).stat().st_size, 0)

    def test_three_sessions_hold_out_the_latest_whatever_the_order_given(self):
        folders = [self.session(n, self.LINE) for n in (2, 3, 1)]
        self.run_tool(*folders)
        self.assertEqual([(f['train_sessions'], f['held_out_session']) for f in self.result()['folds']], [(['s-1', 's-2'], 's-3')])

    def test_more_sessions_are_each_held_out_once_and_never_trained_on(self):
        self.run_tool(*[self.session(n, self.LINE) for n in (1, 2, 3, 4)])
        folds = self.result()['folds']
        self.assertEqual([f['held_out_session'] for f in folds], ['s-1', 's-2', 's-3', 's-4'])
        for fold in folds:
            self.assertNotIn(fold['held_out_session'], fold['train_sessions'])
            self.assertEqual((fold['train_tests'], fold['held_out_tests']), (15, 5))

    def test_held_out_values_do_not_influence_their_own_predictions(self):
        folders = [self.session(1, self.LINE), self.session(2, self.LINE), self.session(3, [(s, 999) for s, _ in self.LINE])]
        self.run_tool(*folders)
        with open(self.root / 'out/predictions.csv', encoding='utf-8') as file:
            rows = list(csv.DictReader(file))
        self.assertEqual([float(r['predicted_mbps']) for r in rows], [2 * s for s, _ in self.LINE])
        self.assertEqual({float(r['baseline_mbps']) for r in rows}, {120})

    def test_no_relationship_is_reported_as_no_better(self):
        # Signal pointed one way in training and the other way in the held-out session.
        folders = [self.session(1, self.LINE), self.session(2, self.LINE), self.session(3, [(s, 240 - 2 * s) for s, _ in self.LINE])]
        code, text = self.run_tool(*folders)
        self.assertEqual((code, self.result()['model_better']), (0, False))
        self.assertIn('did not predict', text)

    def test_noise_alone_rarely_beats_the_average_by_much(self):
        noise = random.Random(7)
        folders = [self.session(n, [(noise.randint(40, 90), noise.uniform(20, 60)) for _ in range(15)]) for n in range(1, 9)]
        self.run_tool(*folders)
        result = self.result()
        self.assertGreater(result['model_mae_mbps'], result['baseline_mae_mbps'] * 0.9)

    def test_too_little_data_gets_no_verdict(self):
        few = [(40, 80), (60, 120)]
        cases = {'two sessions': [self.LINE * 2] * 2, 'few tests': [few] * 3, 'constant signal': [[(70, 90)] * 6] * 3}
        for index, (name, sessions) in enumerate(cases.items()):
            with self.subTest(name):
                code, text = self.run_tool(*[self.session(index * 5 + n + 1, tests) for n, tests in enumerate(sessions)])
                self.assertEqual((code, self.result()['status']), (1, 'insufficient'))
                self.assertIn('Not enough data', text)
                self.assertNotIn('model_mae_mbps', self.result())
                self.assertFalse((self.root / 'out/measured-and-predicted.png').exists())

    def test_a_shortage_removes_an_earlier_verdict(self):
        folders = [self.session(n, self.LINE) for n in (1, 2, 3)]
        self.run_tool(*folders)
        self.run_tool(*folders[:2])
        self.assertEqual(sorted(p.name for p in (self.root / 'out').iterdir()), ['results.json', 'signal-and-throughput.png'])

    def test_failed_excluded_and_other_direction_are_left_out(self):
        extra = [{'status': 'failed', t.FEATURE: 50}, {'status': 'excluded', t.FEATURE: 50, t.TARGET: 9999},
                 {'direction': 'download', t.FEATURE: 50, t.TARGET: 9999}]
        self.run_tool(*[self.session(n, self.LINE + extra) for n in (1, 2, 3)])
        result = self.result()
        self.assertEqual(result['tests'], {'ok': 15, 'failed': 3, 'excluded': 3, 'sessions': 3})
        self.assertAlmostEqual(result['model_mae_mbps'], 0, places=6)

    def test_unusable_data_is_refused(self):
        same = [self.session(1, self.LINE), self.session(2, self.LINE)]
        for name, folder in {'other band': self.session(3, self.LINE, band_ghz='2.4'),
                             'missing value': self.session(4, [{t.FEATURE: '', t.TARGET: 5}]), 'repeated': same[0]}.items():
            with self.subTest(name):
                self.assertEqual(self.run_tool(*same, folder)[0], 2)
        self.assertFalse((self.root / 'out').exists())


if __name__ == '__main__':
    unittest.main()
