import argparse
import json
import re
import statistics
from datetime import datetime
from pathlib import Path


APPS = ("browser", "telegram", "store")
MODES = ("single", "bonded", "reference")
BENCHMARK_ROUTES = ("1.0.0.1", "208.67.222.222", "2606:4700:4700::1001", "9000::1")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def utc(value):
    result = datetime.fromisoformat(value.replace("Z", "+00:00"))
    require(result.utcoffset() is not None, "Capture timestamps must include a time zone")
    return result.timestamp()


def load_json(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def lines(path):
    with path.open(encoding="utf-8-sig") as source:
        for line in source:
            if line.lstrip().startswith("{") and line.endswith("\n"):
                yield json.loads(line)


def check_adapters(run, samples):
    ids = set(run["adapterIds"])
    before = {entry["id"]: entry for entry in run["adaptersBefore"]}
    require(len(ids) == (2 if run["mode"] == "bonded" and run["environment"] == "live" else 1),
            "The run did not nominate the required adapter count")
    require(set(before) == ids, "A nominated adapter had no starting counters")
    previous = before
    for sample in samples:
        now = {entry["id"]: entry for entry in sample["adapters"]}
        require(set(now) == ids, "An adapter disappeared during the transfer")
        for index, row in now.items():
            require(row["index"] == previous[index]["index"] and row["received"] >= previous[index]["received"]
                    and row["sent"] >= previous[index]["sent"], "An adapter changed or its counters reset")
        previous = now
    return {row["index"]: {"received": row["received"] - before[index]["received"],
                           "sent": row["sent"] - before[index]["sent"]} for index, row in previous.items()}


def check_routes(run):
    require(run["primaryNetwork"] == run["profileAfter"], "The primary network changed during the transfer")
    if run["environment"] == "fixture":
        return
    before = {row["destination"]: row.get("index") for row in run["routesBefore"]}
    after = {row["destination"]: row.get("index") for row in run["routesAfter"]}
    require(set(before) == set(BENCHMARK_ROUTES) and before == after, "The route checks are incomplete or changed during the transfer")
    if run["mode"] == "bonded":
        require(set(before.values()) == {run["tunnel"]["index"]}, "A probe did not select the bonded Windows interface")
    else:
        for address, index in before.items():
            require(index == run["primaryIndex"] or (":" in address and index is None),
                    "An Internet route left the nominated primary adapter")


def check_delivery(run, samples):
    ids = set(run["storeFileIds"])
    require(ids and len(ids) == len(run["storeFileIds"]) and run["packageVersion"], "Missing exact Store file IDs or package version")
    before = {job["id"]: job for job in run["deliveryBefore"] if job["id"] in ids}
    require(all(job["bytes"] == 0 and job["inCache"] == 0 for job in before.values()),
            "A target Store download already had bytes or a warm cache at the start")
    seen = {file_id: [] for file_id in ids}
    for sample in samples:
        for job in sample["delivery"]:
            if job["id"] in seen:
                seen[job["id"]].append(job)
    total = 0
    completed = []
    for file_id, jobs in seen.items():
        require(any(job["status"] == "Downloading" for job in jobs), f"Store file {file_id} was not observed in flight")
        tail = jobs[-1]
        require(tail["status"] in ("Complete", "Caching") and tail["size"] > 0 and tail["bytes"] == tail["size"],
                f"Store file {file_id} did not have a complete byte count")
        require(tail["http"] == tail["size"] and tail["peers"] == 0 and tail["cacheServer"] == 0,
                f"Store file {file_id} used a peer, cache, or an unverified HTTP transfer")
        require(all(job["caller"] and not re.search(r"\bWU Client\b|Windows Update", job["caller"], re.IGNORECASE) for job in jobs),
                f"Store file {file_id} was attributed to Windows Update or had no caller evidence")
        require(all(job["size"] in (0, tail["size"]) for job in jobs) and
                all(first["bytes"] <= second["bytes"] and first["http"] <= second["http"]
                    for first, second in zip(jobs, jobs[1:])),
                f"Store file {file_id} changed identity or its counters reset")
        total += tail["size"]
        completed.append({key: tail[key] for key in ("id", "caller", "size", "http", "peers", "cacheServer", "downloadSeconds")})
    require(total == run["payloadBytes"], "The completed Store bytes did not match the package manifest")
    return sorted(completed, key=lambda item: item["id"])


def bridge_evidence(path, start, end, payload, primary):
    samples = {"a": [], "b": []}
    interface_before = {}
    for entry in lines(path):
        name = entry["path"]
        if name not in samples:
            continue
        tick = utc(entry["utc"])
        if entry["kind"] == "bound" and tick <= start:
            interface_before[name] = entry["data"]["Index"]
        if start <= tick <= end:
            require(entry["kind"] not in ("unavailable", "binding_changed", "bound"), "An uplink reconnected during the benchmark")
        if entry["kind"] == "counters":
            samples[name].append((tick, entry["data"]["toGatewayBytes"]))
    require(len(set(interface_before.values())) == 2 and primary in interface_before.values(),
            "Bridge logs did not verify two Windows bindings on this benchmark")
    overlaps = {}
    deltas = {}
    for name, items in samples.items():
        items.sort()
        before = next((pair for pair in reversed(items) if pair[0] <= start), None)
        after = next((pair for pair in items if pair[0] >= end), None)
        require(before is not None and after is not None and start - before[0] <= 3 and after[0] - end <= 3,
                "Bridge counters did not closely bracket the measured window")
        selected = [pair for pair in items if before[0] <= pair[0] <= after[0]]
        require(all(first[1] <= second[1] for first, second in zip(selected, selected[1:])), "A bridge counter reset")
        deltas[name] = after[1] - before[1]
        require(deltas[name] >= payload * 0.05, f"Uplink {name.upper()} carried under 5% of the file size in measured traffic")
        overlaps[name] = [(left[0], right[0]) for left, right in zip(selected, selected[1:])
                          if start <= left[0] and right[0] <= end and right[1] - left[1] >= 32_768]
    require(any(max(first[0], second[0]) < min(first[1], second[1])
                for first in overlaps["a"] for second in overlaps["b"]), "The bridge did not show overlapping material traffic on both uplinks")
    return {name: {"interface": interface_before[name], "receivedBytes": count} for name, count in deltas.items()}


def inspect(path):
    run = load_json(path / "run.json")
    require(run["schema"] == 1 and run["application"] in APPS and run["mode"] in MODES and
            run["environment"] in ("live", "fixture"), "Unsupported capture format")
    require(run["status"] == "captured", run.get("error", "The capture did not complete"))
    start, end = utc(run["startedUtc"]), utc(run["endedUtc"])
    samples = list(lines(path / "samples.jsonl"))
    times = [sample["elapsedMs"] for sample in samples]
    require(len(times) >= 2 and start < end and all(first <= second for first, second in zip(times, times[1:])) and
            times[-1] == run["elapsedMs"] and times[-1] > 0, "The timed capture has missing or inconsistent samples")
    require(abs(end - start - times[-1] / 1000) <= 0.5, "The system clock changed during the capture")
    payload = run["payloadBytes"]
    require(type(payload) is int and payload > 0, "Invalid payload size")
    adapters = check_adapters(run, samples)
    check_routes(run)
    metrics = {"path": str(path), "application": run["application"], "series": run["series"], "mode": run["mode"],
               "round": run["round"], "machine": run["machine"], "network": run["primaryNetwork"], "payloadBytes": payload,
               "start": start, "end": end, "mbps": payload * 8 / (times[-1] * 1000), "adapterDeltas": adapters}
    if run["application"] == "store":
        metrics["delivery"] = check_delivery(run, samples)
        metrics["content"] = [run["packageVersion"], sorted(run["storeFileIds"])]
    else:
        expected, actual = run["expectedSha256"].lower(), run["actualSha256"].lower()
        require(re.fullmatch("[0-9a-f]{64}", expected) and expected == actual, "The downloaded file did not match the expected SHA-256")
        require(samples[-1].get("fileLength") == payload, "The capture did not observe the expected full file")
        metrics["content"] = expected
    if run["environment"] == "live":
        if run["mode"] == "bonded":
            metrics["uplinks"] = bridge_evidence(path / "bridge.jsonl", start, end, payload, run["primaryIndex"])
            require(set(adapters) == {value["interface"] for value in metrics["uplinks"].values()},
                    "The sampled Windows adapters did not match the two bridge bindings")
        else:
            require(run["primaryIndex"] in adapters, "The primary adapter was not sampled")
        require(sum(value["received"] for value in adapters.values()) >= payload,
                "The nominated adapters did not receive a full uncached file's worth of traffic")
    return run["environment"], metrics


def trial(arms, candidate):
    require(set(arms) == set(MODES), "Missing a single, bonded, or reference run")
    require(all(len(arms[mode]) == 1 for mode in MODES), "Duplicate runs for the same arm and round")
    single, bonded, reference = (arms[mode][0] for mode in MODES)
    require(single["machine"] == bonded["machine"] == candidate and reference["machine"] != candidate,
            "The single and bonded runs must use the test laptop and reference must be a second laptop")
    require(single["network"] == bonded["network"] == reference["network"], "The primary network did not match")
    require(single["payloadBytes"] == bonded["payloadBytes"] == reference["payloadBytes"] and
            single["content"] == bonded["content"] == reference["content"], "The content changed between runs")
    ordered = sorted((single, bonded, reference), key=lambda run: run["start"])
    require(all(first["end"] <= second["start"] for first, second in zip(ordered, ordered[1:])),
            "Runs overlapped on the test network")
    return {"round": bonded["round"], "mbps": {mode: arms[mode][0]["mbps"] for mode in MODES},
            "gainVsSinglePct": (bonded["mbps"] / single["mbps"] - 1) * 100,
            "gainVsReferencePct": (bonded["mbps"] / reference["mbps"] - 1) * 100}


def compare(paths, minimum_rounds, threshold):
    groups, fixtures, rejected = {}, [], []
    for path in paths:
        try:
            environment, item = inspect(path)
        except (ValueError, OSError, KeyError, TypeError) as error:
            rejected.append({"path": str(path), "reason": str(error)})
            continue
        if environment == "fixture":
            fixtures.append(item)
            continue
        groups.setdefault((item["series"], item["application"]), []).append(item)
    results = []
    overlapping = set()
    by_network = {}
    for group in groups.values():
        for item in group:
            by_network.setdefault(item["network"], []).append(item)
    for runs in by_network.values():
        ordered = sorted(runs, key=lambda item: item["start"])
        for index, first in enumerate(ordered):
            for second in ordered[index + 1:]:
                if second["start"] >= first["end"]:
                    break
                overlapping.update((first["path"], second["path"]))
    supported = {}
    for (series, app), runs in sorted(groups.items()):
        candidates = {run["machine"] for run in runs if run["mode"] in ("bonded", "single")}
        references = {run["machine"] for run in runs if run["mode"] == "reference"}
        networks = {run["network"] for run in runs}
        rounds = {}
        for run in runs:
            rounds.setdefault(run["round"], {}).setdefault(run["mode"], []).append(run)
        group = {"series": series, "application": app, "rounds": [], "excludedRounds": [], "status": "insufficient-evidence"}
        results.append(group)
        if len(candidates) != 1 or len(references) != 1 or len(networks) != 1:
            group["reason"] = "A series needs one test laptop, one reference laptop and one primary network."
            continue
        cohort = (next(iter(candidates)), next(iter(references)), next(iter(networks)))
        group.update(testMachine=cohort[0], referenceMachine=cohort[1], primaryNetwork=cohort[2])
        for number, arms in sorted(rounds.items()):
            try:
                require(not any(run["path"] in overlapping for sets in arms.values() for run in sets),
                        "The run overlapped another capture on the primary network")
                group["rounds"].append(trial(arms, cohort[0]))
            except ValueError as error:
                group["excludedRounds"].append({"round": number, "reason": str(error)})
        matched = group["rounds"]
        if len(matched) >= minimum_rounds:
            group["medianMbps"] = {mode: statistics.median(row["mbps"][mode] for row in matched) for mode in MODES}
            for measure in ("gainVsSinglePct", "gainVsReferencePct"):
                group[measure] = statistics.median(row[measure] for row in matched)
            group["status"] = ("observed-gain" if min(group["gainVsSinglePct"], group["gainVsReferencePct"]) >= threshold
                               else "below-gain-target")
            if group["status"] == "observed-gain":
                supported.setdefault(cohort, set()).add(app)
    return {"minimumMatchedRounds": minimum_rounds, "targetGainPct": threshold, "comparisons": results,
            "allAppsObservedGain": any(apps == set(APPS) for apps in supported.values()),
            "fixtureCaptures": fixtures, "rejectedCaptures": rejected}


def main():
    parser = argparse.ArgumentParser(description="Compare matched single, bonded, and reference Windows app captures.")
    parser.add_argument("captures", type=Path, nargs="+")
    parser.add_argument("--report", type=Path)
    parser.add_argument("--minimum-rounds", type=int, default=3)
    parser.add_argument("--gain-target", type=float, default=20)
    args = parser.parse_args()
    require(args.minimum_rounds >= 1 and 0 <= args.gain_target <= 1000, "Invalid comparison thresholds")
    output = json.dumps(compare(args.captures, args.minimum_rounds, args.gain_target), indent=2) + "\n"
    if args.report:
        with args.report.open("x", encoding="utf-8") as target:
            target.write(output)
    print(output, end="")


if __name__ == "__main__":
    main()
