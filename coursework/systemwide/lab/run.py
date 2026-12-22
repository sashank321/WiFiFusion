import argparse
import hashlib
import json
import os
import secrets
import shutil
import signal
import statistics
import subprocess
import sys
import tempfile
import time
from pathlib import Path


RELEASE_SHA256 = "7421f5e5801019a8a223e0c0bfdba8d208799b70c34a744b6b5226015f417c93"
ORIGIN_HOST = "origin.fdbt.test"
ORIGIN_V4 = "198.18.4.2"
ORIGIN_V6 = "2001:db8:4::2"
DIRECT_ORIGIN = "198.18.5.2"
RELAY_IP = "198.18.9.1"
WAN = {"a": ("198.18.2", 12, 1_350_000), "b": ("198.18.3", 8, 900_000)}


def run(*args, **kwargs):
    try:
        return subprocess.run(args, check=True, text=True, stdout=subprocess.PIPE, **kwargs).stdout.strip()
    except subprocess.CalledProcessError as error:
        if error.stdout.strip():
            raise RuntimeError(f"{error}: {error.stdout.strip()}") from error
        raise


def sha256(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


class Lab:
    def __init__(self, glorytun, directory, report):
        prefix = f"fdbt-{os.getpid()}"
        self.names = {role: f"{prefix}-{role}" for role in ("client", "gateway", "relay", "origin", "baseline")}
        self.tunnel = {"gateway": f"fg{os.getpid()}", "relay": f"fr{os.getpid()}"}
        self.glorytun = str(glorytun)
        self.directory = directory
        self.report = report
        self.namespaces = []
        self.processes = []

    def in_ns(self, role, *args):
        return ("ip", "netns", "exec", self.names[role], *args)

    def cmd(self, role, *args):
        return run(*self.in_ns(role, *args))

    def start(self, role, *args, logfile):
        return self.start_process(self.in_ns(role, *args), logfile=logfile)

    def start_process(self, command, *, logfile, **kwargs):
        with (self.directory / logfile).open("w") as log:
            process = subprocess.Popen(command, stdout=log, stderr=subprocess.STDOUT, **kwargs)
        self.processes.append(process)
        return process

    def stop(self):
        for process in reversed(self.processes):
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()
        for namespace in reversed(self.namespaces):
            subprocess.run(("ip", "netns", "delete", namespace), check=False)

    def connect(self, left, left_if, right, right_if, prefix, ipv6=None):
        self.cmd(left, "ip", "link", "add", left_if, "type", "veth", "peer", "name", right_if,
                 "netns", self.names[right])
        for role, interface, host in ((left, left_if, 1), (right, right_if, 2)):
            self.address(role, interface, f"{prefix}.{host}/30", f"{ipv6}::{host}/64" if ipv6 else None)

    def address(self, role, interface, ipv4=None, ipv6=None):
        if ipv4:
            self.cmd(role, "ip", "address", "add", ipv4, "dev", interface)
        if ipv6:
            self.cmd(role, "ip", "-6", "address", "add", ipv6, "dev", interface, "nodad")
        self.cmd(role, "ip", "link", "set", interface, "up")

    def setup(self):
        for role, namespace in self.names.items():
            run("ip", "netns", "add", namespace)
            self.namespaces.append(namespace)
            self.address(role, "lo")
            if role in ("gateway", "relay"):
                self.cmd(role, "sysctl", "-qw", "net.ipv4.ip_forward=1", "net.ipv6.conf.all.forwarding=1",
                         "net.ipv4.conf.all.rp_filter=0", "net.ipv4.conf.default.rp_filter=0")
        self.connect("gateway", "lan", "client", "lan", "198.18.1", "2001:db8:1")
        self.connect("relay", "origin", "origin", "lan", "198.18.4", "2001:db8:4")
        self.connect("baseline", "lan", "origin", "direct", "198.18.5")
        self.shape("baseline", "lan", WAN["a"][1])
        self.shape("origin", "direct", WAN["a"][1])
        self.address("relay", "lo", f"{RELAY_IP}/32")
        for index, (path, (prefix, _, _)) in enumerate(WAN.items(), start=101):
            interface = f"wan-{path}"
            self.connect_wan(path, prefix)
            # UDP sockets sharing the remote relay address must use the route matching their source address.
            self.cmd("gateway", "ip", "route", "add", f"{RELAY_IP}/32", "via", f"{prefix}.2", "dev", interface,
                     "onlink", "table", str(index))
            self.cmd("gateway", "ip", "rule", "add", "from", f"{prefix}.1/32", "lookup", str(index))
            self.set_link(path, True)
        self.cmd("gateway", "ip", "route", "add", f"{RELAY_IP}/32", "via", "198.18.2.2", "dev", "wan-a")
        for role, prefix4, prefix6 in (("client", "198.18.1", "2001:db8:1"), ("origin", "198.18.4", "2001:db8:4")):
            self.cmd(role, "ip", "route", "add", "default", "via", f"{prefix4}.1", "mtu", "1280")
            self.cmd(role, "ip", "-6", "route", "add", "default", "via", f"{prefix6}::1", "mtu", "1280")
        self.start_origin()

    def connect_wan(self, path, prefix):
        interface = f"wan-{path}"
        self.connect("gateway", interface, "relay", interface, prefix)

    def start_origin(self):
        (self.directory / "fixture.bin").write_bytes(secrets.token_bytes(self.report["fixture_bytes"]))
        self.report["fixture_sha256"] = sha256(self.directory / "fixture.bin")
        run("openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
            "-subj", f"/CN={ORIGIN_HOST}", "-addext", f"subjectAltName=DNS:{ORIGIN_HOST}",
            "-keyout", str(self.directory / "origin.key"), "-out", str(self.directory / "origin.crt"),
            stderr=subprocess.DEVNULL)
        self.start("origin", sys.executable, str(Path(__file__).with_name("origin.py")), str(self.directory),
                   logfile="origin.log")

    def start_tunnel(self):
        keyfile = self.directory / "tunnel.key"
        keyfile.write_text(run(self.glorytun, "keygen") + "\n", encoding="ascii")
        key = ("keyfile", str(keyfile))
        self.start_relay(keyfile)
        self.start("gateway", self.glorytun, "bind", "0.0.0.0", "65003", "to", RELAY_IP, "65003",
                   "dev", self.tunnel["gateway"], *key,
                   logfile="gateway.log")
        self.configure_tunnel_interface("gateway", 1)
        self.cmd("gateway", "ip", "route", "add", "198.18.4.0/30", "via", "198.18.10.2")
        self.cmd("gateway", "ip", "-6", "route", "add", "2001:db8:4::/64", "via", "2001:db8:10::2")
        for path in WAN:
            self.configure_path(path)

    def start_relay(self, keyfile):
        self.start("relay", self.glorytun, "bind", RELAY_IP, "65003", "dev", self.tunnel["relay"],
                   "keyfile", str(keyfile), logfile="relay.log")
        self.configure_tunnel_interface("relay", 2)
        self.cmd("relay", "ip", "route", "add", "198.18.1.0/30", "via", "198.18.10.1")
        self.cmd("relay", "ip", "-6", "route", "add", "2001:db8:1::/64", "via", "2001:db8:10::1")

    def configure_tunnel_interface(self, role, host):
        device = self.tunnel[role]
        self.wait_for(lambda: self.interface_exists(role, device), f"{role} tunnel interface")
        self.cmd(role, "ip", "link", "set", device, "mtu", "1280")
        self.address(role, device, f"198.18.10.{host}/30", f"2001:db8:10::{host}/64")
        self.cmd(role, self.glorytun, "set", "dev", device, "keepalive", "250ms")

    def interface_exists(self, role, interface):
        check = subprocess.run(self.in_ns(role, "ip", "link", "show", "dev", interface), capture_output=True)
        return check.returncode == 0

    def configure_path(self, path, state="up"):
        prefix, _, byte_rate = WAN[path]
        self.cmd("gateway", self.glorytun, "path", f"{prefix}.1", "dev", self.tunnel["gateway"], state,
                 "rate", "fixed", "tx", str(byte_rate), "rx", str(byte_rate), "beat", "150ms")

    def set_link(self, path, active):
        _, limit, _ = WAN[path]
        for role in ("gateway", "relay"):
            if active:
                self.shape(role, f"wan-{path}", limit)
            else:
                self.cmd(role, "tc", "qdisc", "replace", "dev", f"wan-{path}", "root", "netem", "loss", "100%")

    def shape(self, role, interface, limit):
        self.cmd(role, "tc", "qdisc", "replace", "dev", interface, "root", "handle", "1:", "tbf",
                 "rate", f"{limit}mbit", "burst", "32kb", "latency", "70ms")

    def wait_for(self, check, name, seconds=15):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            if check():
                return
            time.sleep(0.1)
        raise TimeoutError(f"Timed out waiting for {name}")

    def udp_echo(self, address, role="client"):
        return run(*self.in_ns(role, sys.executable, "-c",
                        "import os, socket, sys\n"
                        "family = socket.AF_INET6 if ':' in sys.argv[1] else socket.AF_INET\n"
                        "with socket.socket(family, socket.SOCK_DGRAM) as s:\n"
                        "    s.settimeout(0.55)\n"
                        "    s.connect((sys.argv[1], 8444))\n"
                        "    data = os.urandom(1200)\n"
                        "    s.send(data)\n"
                        "    print(s.recv(4096) == data)\n", address), stderr=subprocess.DEVNULL)

    def udp_ready(self, address):
        try:
            return self.udp_echo(address) == "True"
        except subprocess.CalledProcessError:
            return False

    def counters(self):
        counters = {}
        for path in WAN:
            info = self.cmd("gateway", "ip", "-j", "-s", "link", "show", "dev", f"wan-{path}")
            stats = json.loads(info)[0]["stats64"]
            counters[path] = {direction: stats[direction]["bytes"] for direction in ("rx", "tx")}
        return counters

    @staticmethod
    def delta(before, after):
        return {path: {direction: value - before[path][direction] for direction, value in counters.items()}
                for path, counters in after.items()}

    def download_command(self, label, address, role, destination):
        target = f"[{address}]" if ":" in address else address
        return self.in_ns(role, *self.curl_command("curl", label, (target, 8443), self.directory / "origin.crt", destination))

    @staticmethod
    def curl_command(client, label, server, certificate, destination):
        address, port = server
        return (client, "-q", "--noproxy", "*", "--fail", "--silent", "--show-error", "--http1.1",
                "--connect-timeout", "3", "--max-time", "60", "--cacert", str(certificate),
                "--resolve", f"{ORIGIN_HOST}:{port}:{address}", "--output", str(destination),
                "--write-out", "%{time_total}", f"https://{ORIGIN_HOST}:{port}/file/{label}")

    def download(self, label, address=ORIGIN_V4, drop=None, role="client", standby=None, *, restore=None):
        destination = self.directory / f"{label}.bin"
        command = self.download_command(label, address, role, destination)
        before = self.counters()
        with subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) as transfer:
            self.processes.append(transfer)
            if drop or restore:
                def enough_data_before_drop():
                    current = self.delta(before, self.counters())
                    if transfer.poll() is not None:
                        raise RuntimeError("Transfer exited before the simulated link drop")
                    paths_in_use = all(counts["rx"] >= 256 * 1024 for path, counts in current.items() if path != standby)
                    return paths_in_use and (not restore or destination.exists() and destination.stat().st_size > 0)

                try:
                    self.wait_for(enough_data_before_drop, "transfer progress before the simulated outage")
                    if restore:
                        outage, at_restore = self.interrupt_and_restore(transfer, destination, restore)
                    else:
                        self.set_link(drop, False)
                        at_drop = self.counters()
                except BaseException:
                    transfer.kill()
                    transfer.communicate()
                    raise
            elapsed, error = transfer.communicate()
        after = self.counters()
        result = {"case": label, "exit_code": transfer.returncode, "seconds": float(elapsed),
                  "bytes": destination.stat().st_size if destination.exists() else 0,
                  "wan_bytes": self.delta(before, after)}
        if error:
            result["error"] = error.strip()
        if drop:
            result["after_drop_wan_bytes"] = self.delta(at_drop, after)
        if restore:
            result["outage"] = outage
            result["after_restore_wan_bytes"] = self.delta(at_restore, after)
        self.report["downloads"].append(result)
        if label == "both_links_down":
            require(transfer.returncode == 28, f"Expected an HTTPS timeout while links were down: {result}")
            require(result["bytes"] == 0, "Received data with both WAN links down")
            print(f"{label}: timed out without receiving file data", flush=True)
            return result
        require(transfer.returncode == 0, f"{label}: curl exited {transfer.returncode}: {error.strip()}")
        digest = sha256(destination)
        result["sha256"] = digest
        result["goodput_mbps"] = round(result["bytes"] * 8 / result["seconds"] / 1_000_000, 3)
        require(digest == self.report["fixture_sha256"], f"{label}: downloaded bytes do not match the origin")
        destination.unlink()
        print(f"{label}: {result['goodput_mbps']:.2f} Mbps, WAN bytes {result['wan_bytes']}", flush=True)
        if drop:
            require(result["after_drop_wan_bytes"][drop]["rx"] == 0, "Cut WAN continued receiving traffic")
            survivor = "b" if drop == "a" else "a"
            require(result["after_drop_wan_bytes"][survivor]["rx"] > 1024 * 1024, "Surviving path did not carry the rest")
        if restore:
            restored = result["after_restore_wan_bytes"]
            require(restored[restore]["rx"] > 1024 * 1024, "Restored WAN did not carry the ongoing transfer")
            require(all(data["rx"] == 0 for path, data in restored.items() if path != restore),
                    "The disabled WAN received traffic after recovery")
        return result

    def interrupt_and_restore(self, transfer, destination, path):
        for link in WAN:
            self.set_link(link, False)
        time.sleep(0.5)  # Allow packets already delivered to the client to reach the file writer.
        before = self.counters()
        received = destination.stat().st_size
        started = time.monotonic()
        time.sleep(3)
        after = self.counters()
        outage = {"seconds": round(time.monotonic() - started, 3), "file_bytes": received,
                  "wan_bytes": self.delta(before, after), "restored_path": path}
        require(transfer.poll() is None and destination.stat().st_size == received,
                "The original transfer did not remain open without receiving data during the outage")
        require(all(data["rx"] == 0 for data in outage["wan_bytes"].values()), "WAN data arrived during the full outage")
        self.set_link(path, True)
        return outage, after

    def benchmark(self, trial):
        samples = {}
        samples["direct"] = self.download(f"direct_{trial}", DIRECT_ORIGIN, role="baseline")
        for path in WAN:
            other = "b" if path == "a" else "a"
            self.set_link(other, False)
            self.wait_for(lambda: self.udp_ready(ORIGIN_V4), f"UDP via WAN {path.upper()}")
            sample = self.download(f"only_{path}_{trial}")
            samples[f"only_{path}"] = sample
            require(sample["wan_bytes"][other]["rx"] == 0, f"Unexpected traffic on disabled WAN {other}")
            self.set_link(other, True)
            self.wait_for_both_paths()
        bonded = self.download(f"both_links_{trial}")
        samples["both_links"] = bonded
        for path in WAN:
            require(bonded["wan_bytes"][path]["rx"] > bonded["bytes"] // 10,
                    f"WAN {path} did not carry a material share of the single HTTPS connection")
        return {case: sample["goodput_mbps"] for case, sample in samples.items()}

    def wait_for_both_paths(self):
        self.wait_for(lambda: self.path_status().count("path UP OK ") == len(WAN), "both WAN paths to be usable")

    def path_status(self):
        return self.cmd("gateway", self.glorytun, "path", "dev", self.tunnel["gateway"])

    def rtt_by_path(self):
        fields = [line.split() for line in self.path_status().splitlines()]
        rtt_by_address = {row[3]: float(row[10]) for row in fields if len(row) >= 11 and row[0] == "path"}
        return {path: rtt_by_address.get(f"{prefix}.1", 0) for path, (prefix, _, _) in WAN.items()}

    def test_asymmetric_paths(self, baseline, single_tunnel):
        for role in ("gateway", "relay"):
            self.cmd(role, "tc", "qdisc", "replace", "dev", "wan-b", "parent", "1:1", "handle", "10:",
                     "netem", "delay", "35ms")
        delayed = self.download("extra_latency_on_b")
        rtt = self.rtt_by_path()
        result = {"added_rtt_on_b_ms": 70, "observed_rtt_ms": rtt, "bonded_mbps": delayed["goodput_mbps"],
                  "gain_over_faster_single_path_pct": round((delayed["goodput_mbps"] / baseline - 1) * 100, 2)}
        self.report["asymmetric_rtt"] = result
        require(rtt["b"] - rtt["a"] >= 30, f"Expected a measurable RTT gap in the asymmetric test: {rtt}")
        self.configure_path("b", "backup")
        backup_address = f"{WAN['b'][0]}.1"

        def relay_has_backup():
            output = self.cmd("relay", self.glorytun, "path", "dev", self.tunnel["relay"])
            return any(line.startswith("path BACKUP ") and line.split()[7] == backup_address
                       for line in output.splitlines())

        self.wait_for(relay_has_backup, "relay to acknowledge standby WAN B")
        guarded = self.download("high_latency_b_in_standby")
        result["standby_mode_mbps"] = guarded["goodput_mbps"]
        require(guarded["wan_bytes"]["b"]["rx"] < guarded["bytes"] // 20,
                "Standby path carried payload while the primary path was healthy")
        require(guarded["goodput_mbps"] >= single_tunnel * 0.8, "Standby mode did not restore primary-path throughput")
        self.download("standby_takes_over", drop="a", standby="b")
        self.set_link("a", True)
        for role in ("gateway", "relay"):
            self.cmd(role, "tc", "qdisc", "delete", "dev", "wan-b", "root")
        self.set_link("b", True)
        self.configure_path("b")
        self.wait_for_both_paths()

    def exercise(self, trials):
        self.setup()
        self.start_tunnel()
        self.wait_for_both_paths()
        self.wait_for(lambda: self.udp_ready(ORIGIN_V6), "IPv6 UDP through the tunnel")
        self.report["udp_echo_bytes_by_ip_version"] = {"ipv4": 1200, "ipv6": 1200}
        medians, baseline = self.measure(trials)
        self.report["bonded_path_status"] = self.path_status()
        self.test_asymmetric_paths(baseline, medians["only_a"])
        self.shape("origin", "lan", 6)
        self.set_link("b", False)
        self.wait_for(lambda: self.udp_ready(ORIGIN_V4), "single WAN with an origin cap")
        capped_one = self.download("capped_only_a")
        self.set_link("b", True)
        self.wait_for_both_paths()
        capped_both = self.download("capped_both")
        self.report["shared_origin_cap"] = {"rate_mbps": 6, "one_path_mbps": capped_one["goodput_mbps"],
                                            "bonded_mbps": capped_both["goodput_mbps"]}
        require(capped_both["goodput_mbps"] <= 6.4, "Bonded throughput exceeded the shared origin cap")
        self.cmd("origin", "tc", "qdisc", "delete", "dev", "lan", "root")
        self.test_failover()
        self.check_requests()
        require(self.report["gain_over_faster_single_path_pct"] >= 20,
                "Bonded throughput fell below the lab target of 20% over the faster single path")

    def measure(self, trials):
        rates = [self.benchmark(trial) for trial in range(1, trials + 1)]
        medians = {case: statistics.median(sample[case] for sample in rates) for case in rates[0]}
        self.report["median_goodput_mbps"] = medians
        baseline = max(medians[case] for case in ("direct", "only_a", "only_b"))
        self.report["gain_over_faster_single_path_pct"] = round((medians["both_links"] / baseline - 1) * 100, 2)
        return medians, baseline

    def test_failover(self):
        self.download("drop_a_mid_transfer", ORIGIN_V6, drop="a")
        self.set_link("a", True)
        self.wait_for_both_paths()
        self.download("drop_b_mid_transfer", drop="b")
        self.set_link("a", False)
        self.download("both_links_down")
        self.set_link("b", True)
        self.configure_path("b")
        self.wait_for(lambda: self.udp_ready(ORIGIN_V4), "one WAN to recover")
        self.download("restored_b")
        for path, address in (("b", ORIGIN_V4), ("a", ORIGIN_V6)):
            for link in WAN:
                self.set_link(link, True)
            self.wait_for_both_paths()
            self.download(f"both_links_drop_restore_{path}", address, restore=path)

    def check_requests(self):
        requests = [json.loads(line) for line in (self.directory / "origin.log").read_text().splitlines()
                    if line.startswith("{")]
        self.report["origin_requests"] = requests
        for sample in self.report["downloads"]:
            expected = [] if sample["case"] == "both_links_down" else [200]
            actual = [r["status"] for r in requests if r["path"] == f"/file/{sample['case']}"]
            require(actual == expected, f"Unexpected number of origin requests for {sample['case']}: {actual}")


def exit_on_signal(_signum, _frame):
    raise KeyboardInterrupt


def lab_arguments():
    parser = argparse.ArgumentParser(description="Run the isolated two-WAN Glorytun lab inside a private mount namespace.")
    parser.add_argument("--glorytun", type=Path, required=True)
    parser.add_argument("--report", type=Path, required=True)
    parser.add_argument("--trials", type=int, choices=range(1, 11), default=3)
    return parser


def run_lab(args, lab_type=Lab, *, windows=False):
    require(os.geteuid() == 0, "Run as root in an isolated Linux mount namespace")
    require(os.readlink("/proc/self/ns/mnt") != os.readlink("/proc/1/ns/mnt"),
            "Start the lab with unshare --mount --propagation private")
    clients = ("pwsh.exe", "node.exe", "curl.exe", "wslpath") if windows else ("curl",)
    for tool in ("ip", "tc", "sysctl", "openssl", *clients):
        require(shutil.which(tool), f"Missing dependency: {tool}")
    require(sha256(args.glorytun) == RELEASE_SHA256, "Glorytun binary does not match the pinned x86-64 release")
    report = {"tunnel": "Glorytun UDP 0.3.1", "tunnel_sha256": RELEASE_SHA256,
              "wan_rate_mbps": {key: config[1] for key, config in WAN.items()},
              "fixture_bytes": 8 * 1024 * 1024, "trials": args.trials, "downloads": [], "passed": False}
    signal.signal(signal.SIGTERM, exit_on_signal)
    args.report.parent.mkdir(parents=True, exist_ok=True)
    work_dir = args.report.parent.resolve() if windows else None
    with tempfile.TemporaryDirectory(prefix="fdbt-systemwide-", dir=work_dir) as directory:
        lab = lab_type(args.glorytun.resolve(), Path(directory), report)
        try:
            lab.exercise(args.trials)
            report["passed"] = True
        except BaseException as error:
            report["error"] = str(error)
            for role in ("gateway", "relay"):
                if lab.names[role] in lab.namespaces and lab.interface_exists(role, lab.tunnel[role]):
                    try:
                        report[f"{role}_paths"] = lab.cmd(role, lab.glorytun, "path", "dev", lab.tunnel[role])
                    except (subprocess.CalledProcessError, RuntimeError) as status_error:
                        report[f"{role}_paths_error"] = str(status_error)
            raise
        finally:
            try:
                lab.stop()
            except BaseException as error:
                report["passed"] = False
                report["cleanup_error"] = str(error)
                raise
            finally:
                for log in sorted(Path(directory).glob("*.log")):
                    report[f"{log.stem}_log_tail"] = log.read_text(errors="replace").splitlines()[-20:]
                args.report.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")


def main(lab_type=Lab, *, windows=False):
    run_lab(lab_arguments().parse_args(), lab_type, windows=windows)


if __name__ == "__main__":
    main()
