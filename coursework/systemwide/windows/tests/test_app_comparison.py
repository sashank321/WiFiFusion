import json
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from compare_app_transfers import APPS, BENCHMARK_ROUTES, compare, inspect


PAYLOAD = 4 * 1024 * 1024
HASH = "b" * 64


def stamp(second):
    return datetime.fromtimestamp(second, timezone.utc).isoformat()


def write_lines(path, entries):
    path.write_text("".join(json.dumps(entry) + "\n" for entry in entries), encoding="utf-8")


def make_capture(directory, app, mode, number, start, elapsed, *, environment="live", same_machine=False,
                 peers=0, warmed=False, drop=False):
    directory.mkdir()
    indices = [7, 9] if mode == "bonded" else [7]
    routes = [{"destination": destination, "index": 12 if mode == "bonded" else 7} for destination in BENCHMARK_ROUTES]
    capture = {"schema": 1, "status": "captured", "environment": environment, "series": "comparison", "application": app,
               "mode": mode, "round": number, "machine": "B" if mode == "reference" and not same_machine else "A",
               "primaryNetwork": "primary", "profileAfter": "primary", "primaryIndex": 7, "adapterIds": [str(i) for i in indices],
               "routesBefore": routes, "routesAfter": routes, "tunnel": {"index": 12}, "payloadBytes": PAYLOAD,
               "startedUtc": stamp(start), "endedUtc": stamp(start + elapsed), "elapsedMs": elapsed * 1000,
               "expectedSha256": HASH, "actualSha256": HASH, "packageVersion": "Sample_1.0", "storeFileIds": ["store-payload"]}
    samples = []
    for fraction in (0, 0.5, 1):
        count = int(PAYLOAD * fraction)
        snapshot = {"elapsedMs": elapsed * fraction * 1000, "utc": stamp(start + elapsed * fraction),
                    "fileLength": count, "adapters": [{"id": str(i), "index": i, "received": 128 + count // len(indices),
                                                      "sent": 32} for i in indices]}
        if app == "store":
            snapshot["delivery"] = [{"id": "store-payload", "status": "Complete" if fraction == 1 else "Downloading",
                                     "size": PAYLOAD, "bytes": count, "http": int(count * (1 - peers)),
                                     "peers": int(count * peers), "cacheServer": 0, "inCache": count,
                                     "caller": "Microsoft Store", "downloadSeconds": elapsed * fraction}]
        samples.append(snapshot)
    capture["adaptersBefore"] = samples[0]["adapters"]
    capture["deliveryBefore"] = [{"id": "store-payload", "bytes": 32, "inCache": 32}] if warmed else []
    (directory / "run.json").write_text(json.dumps(capture), encoding="utf-8")
    write_lines(directory / "samples.jsonl", samples)
    if mode == "bonded":
        events = []
        for label, number in (("a", 7), ("b", 9)):
            events.append({"path": label, "utc": stamp(start - 1), "kind": "bound", "data": {"Index": number}})
            for index in range(elapsed + 2):
                events.append({"path": label, "utc": stamp(start - 0.1 + index), "kind": "counters",
                               "data": {"toGatewayBytes": index * PAYLOAD // (2 * elapsed)}})
        if drop:
            events.append({"path": "b", "utc": stamp(start + 1.8), "kind": "unavailable"})
        write_lines(directory / "bridge.jsonl", events)
    return directory


class AppComparisonTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name)

    def tearDown(self):
        self.directory.cleanup()

    def test_complete_repeated_pairs(self):
        paths = []
        for app_id, app in enumerate(APPS):
            for number in range(1, 4):
                for arm_id, (mode, seconds) in enumerate(zip(("single", "bonded", "reference"), (8, 4, 9))):
                    begin = 10000 + (app_id * 1000) + number * 100 + arm_id * 20
                    paths.append(make_capture(self.root / f"{app}-{number}-{mode}", app, mode, number, begin, seconds))
        result = compare(paths, 3, 20)
        self.assertTrue(result["allAppsObservedGain"])
        self.assertFalse(result["rejectedCaptures"])
        for group in result["comparisons"]:
            self.assertEqual(group["gainVsSinglePct"], 100)
            self.assertEqual(len(group["rounds"]), 3)

    def test_cached_and_peer_assisted_store_runs_are_rejected(self):
        warm = make_capture(self.root / "warm", "store", "single", 1, 100, 8, warmed=True)
        peer = make_capture(self.root / "peer", "store", "bonded", 1, 120, 5, peers=0.25)
        with self.assertRaisesRegex(ValueError, "warm cache"):
            inspect(warm)
        with self.assertRaisesRegex(ValueError, "used a peer"):
            inspect(peer)

    def test_reconnect_and_overlapping_rounds_do_not_qualify(self):
        broken = make_capture(self.root / "break", "browser", "bonded", 1, 100, 5, drop=True)
        with self.assertRaisesRegex(ValueError, "reconnected"):
            inspect(broken)
        paths = [make_capture(self.root / mode, "browser", mode, 1, start, 5)
                 for mode, start in (("single", 100), ("bonded", 101), ("reference", 130))]
        result = compare(paths, 1, 20)
        self.assertIn("overlapped", result["comparisons"][0]["excludedRounds"][0]["reason"])
        self.assertFalse(result["allAppsObservedGain"])

    def test_fixtures_and_same_device_reference_do_not_prove_a_gain(self):
        fixture = make_capture(self.root / "fixture", "browser", "single", 1, 100, 8, environment="fixture")
        real = [make_capture(self.root / mode, "browser", mode, 1, start, 5, same_machine=True)
                for mode, start in (("single", 100), ("bonded", 110), ("reference", 130))]
        result = compare([fixture, *real], 1, 20)
        self.assertEqual(len(result["fixtureCaptures"]), 1)
        self.assertEqual(result["comparisons"][0]["status"], "insufficient-evidence")
        self.assertFalse(result["allAppsObservedGain"])

    def test_a_new_payload_between_rounds_is_allowed_but_a_mismatch_within_a_pair_is_not(self):
        paths = []
        for number in (1, 2):
            for index, mode in enumerate(("single", "bonded", "reference")):
                path = make_capture(self.root / f"{number}-{mode}", "browser", mode, number, number * 100 + index * 20, 5)
                if number == 2:
                    report = json.loads((path / "run.json").read_text())
                    report["actualSha256"] = report["expectedSha256"] = "c" * 64
                    (path / "run.json").write_text(json.dumps(report))
                paths.append(path)
        self.assertEqual(len(compare(paths, 2, 20)["comparisons"][0]["rounds"]), 2)
        report = json.loads((paths[-1] / "run.json").read_text())
        report["actualSha256"] = report["expectedSha256"] = "d" * 64
        (paths[-1] / "run.json").write_text(json.dumps(report))
        self.assertIn("content changed", compare(paths, 2, 20)["comparisons"][0]["excludedRounds"][0]["reason"])


if __name__ == "__main__":
    unittest.main()
