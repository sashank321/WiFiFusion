"""Test whether Wi-Fi signal strength predicts throughput better than always guessing the average.

Reads sessions made by measure_throughput.py. Needs the packages in requirements.txt.
Run from the coursework folder:

    python scripts/train_model.py                         every measured session in data/raw
    python scripts/train_model.py data/raw/s-... data/raw/s-... --direction download

Whole sessions are held out, never single tests, because tests from one session resemble each
other. With three sessions the latest is held out; with more, each is held out in turn. Both
predictors see the same training data and are judged on the same held-out tests. Results go to
reports/throughput-model/. The method is in docs/EXPERIMENT_PROTOCOL.md.
"""
import argparse
import csv
import json
import sys
from pathlib import Path

import matplotlib
import numpy
import pandas
import sklearn
from sklearn.dummy import DummyRegressor
from sklearn.linear_model import LinearRegression
from sklearn.metrics import mean_absolute_error

matplotlib.use('Agg')
from matplotlib import pyplot  # noqa: E402

PROJECT = Path(__file__).resolve().parent.parent
FEATURE, TARGET = 'signal_before_percent', 'throughput_mbps'
# Starting points chosen for this project, not proven sample sizes.
MIN_SESSIONS, MIN_TESTS, MIN_SIGNAL_RANGE = 3, 15, 10
# Settings that must match for a model that only knows the signal.
SETTINGS = ('ap_bssid', 'band_ghz', 'channel', 'channel_width_mhz', 'server_ip')


class DataError(Exception):
    """The recordings cannot be used together or read."""


def read_csv(path):
    with open(path, encoding='utf-8', newline='') as file:
        return list(csv.DictReader(file))


def load(folders, direction):
    """(valid tests as a table, counts of all tests by status). Valid tests keep their session's start time."""
    tests, settings, counts, seen = [], {}, {'ok': 0, 'failed': 0, 'excluded': 0}, set()
    for folder in map(Path, folders):
        sessions = read_csv(folder / 'sessions.csv')
        if len(sessions) != 1:
            raise DataError(f'{folder.name}: sessions.csv should have exactly one row')
        used = False
        for row in read_csv(folder / 'measurements.csv'):
            if row['direction'] != direction:
                continue
            if row['run_id'] in seen:
                raise DataError(f"{folder.name}: test {row['run_id']} appears twice")
            seen.add(row['run_id'])
            if row['status'] not in counts:
                raise DataError(f"{folder.name}: unknown status {row['status']!r}")
            counts[row['status']] += 1
            if row['status'] != 'ok':
                continue
            try:
                signal, speed, distance = float(row[FEATURE]), float(row[TARGET]), float(row['distance_m'])
            except ValueError:
                raise DataError(f"{folder.name}: test {row['run_id']} is marked ok but has a missing value") from None
            used = True
            tests.append({'run_id': row['run_id'], 'session_id': row['session_id'], 'started': sessions[0]['started_at_utc'],
                          'distance_m': distance, FEATURE: signal, TARGET: speed})
        if used:
            settings[folder.name] = sessions[0]
    different = [name for name in SETTINGS if len({s[name] for s in settings.values()}) > 1]
    if different:
        raise DataError(f"These sessions differ in {', '.join(different)}, so one signal-only model cannot cover them. "
                        'Choose sessions with the same settings')
    columns = ['run_id', 'session_id', 'started', 'distance_m', FEATURE, TARGET]
    return pandas.DataFrame(tests, columns=columns), counts


def shortage(tests):
    """Why there is too little data for an evaluation, or ''."""
    problems = []
    if tests['session_id'].nunique() < MIN_SESSIONS:
        problems.append(f"{tests['session_id'].nunique()} of {MIN_SESSIONS} sessions")
    if len(tests) < MIN_TESTS:
        problems.append(f'{len(tests)} of {MIN_TESTS} valid tests')
    spread = tests[FEATURE].max() - tests[FEATURE].min() if len(tests) else 0
    if spread < MIN_SIGNAL_RANGE:
        problems.append(f'signal varies by {spread:g} of {MIN_SIGNAL_RANGE} points')
    return '; '.join(problems)


def splits(tests):
    """Pairs of (training session IDs, held-out session ID), oldest session first."""
    ordered = list(tests.sort_values(['started', 'session_id'])['session_id'].unique())
    held_out = ordered[-1:] if len(ordered) == 3 else ordered
    return [([s for s in ordered if s != test], test) for test in held_out]


def evaluate(tests):
    """Held-out predictions from the signal model and from the training average, plus per-session errors."""
    predictions, folds = [], []
    for train_ids, test_id in splits(tests):
        train, test = tests[tests['session_id'].isin(train_ids)], tests[tests['session_id'] == test_id]
        model = LinearRegression().fit(train[[FEATURE]], train[TARGET])
        baseline = DummyRegressor(strategy='mean').fit(train[[FEATURE]], train[TARGET])
        part = test.assign(predicted_mbps=model.predict(test[[FEATURE]]), baseline_mbps=baseline.predict(test[[FEATURE]]))
        predictions.append(part)
        folds.append({'train_sessions': train_ids, 'held_out_session': test_id,
                      'train_tests': len(train), 'held_out_tests': len(test),
                      'model_mae_mbps': mean_absolute_error(part[TARGET], part['predicted_mbps']),
                      'baseline_mae_mbps': mean_absolute_error(part[TARGET], part['baseline_mbps'])})
    return pandas.concat(predictions, ignore_index=True), folds


def summarize(tests, counts, direction):
    result = {'status': 'insufficient', 'reason': shortage(tests), 'direction': direction,
              'tests': {**counts, 'sessions': int(tests['session_id'].nunique())},
              'signal_percent_range': [float(tests[FEATURE].min()), float(tests[FEATURE].max())] if len(tests) else None,
              'minimums': {'sessions': MIN_SESSIONS, 'valid_tests': MIN_TESTS, 'signal_range_points': MIN_SIGNAL_RANGE},
              'versions': {'python': sys.version.split()[0], 'pandas': pandas.__version__, 'numpy': numpy.__version__,
                           'scikit-learn': sklearn.__version__, 'matplotlib': matplotlib.__version__}}
    if result['reason']:
        return result, None
    predictions, folds = evaluate(tests)
    model_mae = mean_absolute_error(predictions[TARGET], predictions['predicted_mbps'])
    baseline_mae = mean_absolute_error(predictions[TARGET], predictions['baseline_mbps'])
    fitted = LinearRegression().fit(tests[[FEATURE]], tests[TARGET])
    result.update(status='evaluated', folds=folds, model_mae_mbps=model_mae, baseline_mae_mbps=baseline_mae,
                  model_better=bool(model_mae < baseline_mae),
                  sessions_where_model_better=sum(f['model_mae_mbps'] < f['baseline_mae_mbps'] for f in folds),
                  # Fitted on all valid tests to describe them. The errors above never used this line.
                  line_on_all_tests={'mbps_per_signal_point': float(fitted.coef_[0]), 'intercept_mbps': float(fitted.intercept_)})
    return result, predictions


def describe(result):
    t = result['tests']
    lines = [f"{result['direction'].capitalize()} tests: {t['ok']} valid, {t['excluded']} excluded, {t['failed']} failed, "
             f"in {t['sessions']} sessions"]
    if result['signal_percent_range']:
        lines.append('Signal covered: {:g}% to {:g}%'.format(*result['signal_percent_range']))
    if result['status'] != 'evaluated':
        return '\n'.join([*lines, '', f"Not enough data for a verdict: {result['reason']}."])
    lines += ['', 'Average error on held-out tests (lower is better):',
              f"  Signal model    {result['model_mae_mbps']:.2f} Mbps", f"  Always average  {result['baseline_mae_mbps']:.2f} Mbps", '']
    folds = len(result['folds'])
    if result['model_better']:
        lines.append(f"Signal predicted throughput better than the average here, in {result['sessions_where_model_better']} of {folds} held-out sessions.")
    else:
        lines.append('Signal did not predict throughput better than the average here.')
    if folds == 1:
        lines.append('Only one session was held out, so this is limited evidence.')
    lines.append('This applies to this adapter, access point, band and place, and only within the signal range above.')
    return '\n'.join(lines)


INK, MUTED, GRID, AXIS = '#191919', '#666666', '#e7e7e7', '#c2c2c2'
POINT = '#257de0'


def new_chart(title, subtitle, xlabel, ylabel, size):
    figure, axes = pyplot.subplots(figsize=size, dpi=160, layout='constrained')
    axes.set_title(title + '\n' * (subtitle.count('\n') + 1), loc='left', color=INK, fontsize=12, fontweight='bold')
    axes.text(0, 1.02, subtitle, transform=axes.transAxes, color=MUTED, fontsize=9, va='bottom')
    axes.set_xlabel(xlabel, color=MUTED, fontsize=9)
    axes.set_ylabel(ylabel, color=MUTED, fontsize=9)
    axes.grid(color=GRID, linewidth=0.8)
    axes.set_axisbelow(True)
    axes.tick_params(colors=MUTED, labelsize=9, length=0)
    axes.spines[['top', 'right']].set_visible(False)
    axes.spines[['left', 'bottom']].set_color(AXIS)
    return figure, axes


def name_line(axes):
    # Outside the plot, so it never covers a test.
    axes.legend(loc='upper left', bbox_to_anchor=(0, -0.14), frameon=False, fontsize=9, labelcolor=MUTED, borderaxespad=0, handlelength=1.6)


def draw_points(axes, x, y):
    axes.scatter(x, y, s=46, color=POINT, edgecolor='white', linewidth=1.2, alpha=0.9, zorder=3)


def draw(tests, result, predictions, folder):
    figure, axes = new_chart('Wi-Fi signal and measured throughput',
                             f"{len(tests)} valid {result['direction']} tests in {result['tests']['sessions']} sessions",
                             'Signal before the test (%)', 'Throughput (Mbps)', (6.4, 4.2))
    draw_points(axes, tests[FEATURE], tests[TARGET])
    if predictions is not None:
        line = result['line_on_all_tests']
        ends = numpy.array(result['signal_percent_range'])
        heights = line['intercept_mbps'] + line['mbps_per_signal_point'] * ends
        axes.plot(ends, heights, color=INK, linewidth=2, zorder=2, label='Line fitted to all of these tests')
        name_line(axes)
    axes.set_ylim(bottom=0)
    figure.savefig(folder / 'signal-and-throughput.png')
    pyplot.close(figure)
    if predictions is None:
        return
    figure, axes = new_chart('Measured and predicted throughput',
                             f"Average error on held-out tests: {result['model_mae_mbps']:.1f} Mbps.\n"
                             f"Always guessing the average: {result['baseline_mae_mbps']:.1f} Mbps.",
                             'Measured (Mbps)', 'Predicted from signal (Mbps)', (5.2, 5.6))
    low = min(0, predictions['predicted_mbps'].min())
    high = max(predictions[TARGET].max(), predictions['predicted_mbps'].max()) * 1.08
    axes.plot([low, high], [low, high], color=AXIS, linewidth=2, zorder=1, label='Perfect prediction')
    name_line(axes)
    draw_points(axes, predictions[TARGET], predictions['predicted_mbps'])
    axes.set(xlim=(low, high), ylim=(low, high), aspect='equal')
    figure.savefig(folder / 'measured-and-predicted.png')
    pyplot.close(figure)


def main(argv=None):
    parser = argparse.ArgumentParser(description='Compare a signal-only throughput model with the training average.')
    parser.add_argument('sessions', nargs='*', type=Path, help='session folders; default is every measured one in data/raw')
    parser.add_argument('--direction', choices=('upload', 'download'), default='upload')
    parser.add_argument('--output', type=Path, default=PROJECT / 'reports/throughput-model')
    args = parser.parse_args(argv)
    folders = args.sessions or sorted(p.parent for p in (PROJECT / 'data/raw').glob('*/measurements.csv'))
    if not folders:
        print('No measurements found. Run scripts/measure_throughput.py first.', file=sys.stderr)
        return 2
    try:
        tests, counts = load(folders, args.direction)
    except (DataError, OSError, KeyError) as error:
        print(f'Could not use the measurements: {error}', file=sys.stderr)
        return 2
    result, predictions = summarize(tests, counts, args.direction)
    print(describe(result))
    if len(tests):
        args.output.mkdir(parents=True, exist_ok=True)
        # Remove an earlier run's files, so a verdict or chart can't outlive the data behind it.
        for name in ('predictions.csv', 'measured-and-predicted.png', 'signal-and-throughput.png'):
            (args.output / name).unlink(missing_ok=True)
        (args.output / 'results.json').write_text(json.dumps(result, indent=2) + '\n', encoding='utf-8')
        if predictions is not None:
            predictions.drop(columns='started').to_csv(args.output / 'predictions.csv', index=False, float_format='%.3f', lineterminator='\n')
        draw(tests, result, predictions, args.output)
        print(f'\nSaved to {args.output}')
    return 0 if result['status'] == 'evaluated' else 1


if __name__ == '__main__':
    sys.exit(main())
