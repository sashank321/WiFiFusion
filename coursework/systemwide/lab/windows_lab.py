import json
import ntpath
import secrets
import socket
import subprocess
import sys
from pathlib import Path

from systemwide.gateway.windows_gateway import event_lines

from .run import DIRECT_ORIGIN, Lab, ORIGIN_V4, ORIGIN_V6, RELAY_IP, WAN, main, require, run


ROOT = Path(__file__).resolve().parents[2]
LOOPBACK = "127.0.0.1"
RELAY_PORT = 65003
BRIDGE_SCRIPT = ROOT / "systemwide" / "windows" / "uplink_bridge.ps1"
LOOPBACK_RELAY = Path(__file__).with_name("windows_loopback_relay.mjs")


def windows_path(path):
    return run("wslpath", "-aw", str(path))


def endpoint(address):
    return f"{address[0]}:{address[1]}"


class WindowsLab(Lab):
    bridge_log = "windows-bridge.log"

    def __init__(self, glorytun, directory, report):
        super().__init__(glorytun, directory, report)
        namespace_prefix = self.names["gateway"].removesuffix("-gateway")
        for path in WAN:
            for side in ("near", "far"):
                self.names[f"{side}-{path}"] = f"{namespace_prefix}-{side}-{path}"
        self.relay_network = {"a": "198.18.6", "b": "198.18.7"}
        self.ports = {}
        self.bridge = None
        self.loopback_relay = None
        self.stop_file = self.directory / "stop-windows-bridge"
        self.host_address, self.guest_address = self.windows_network()

    def connect_wan(self, path, prefix):
        interface = f"wan-{path}"
        relay_prefix = self.relay_network[path]
        self.connect("gateway", interface, f"near-{path}", "wire", prefix)
        self.connect("relay", interface, f"far-{path}", "wire", relay_prefix)
        self.address(f"near-{path}", "lo", f"{RELAY_IP}/32")
        self.cmd(f"far-{path}", "ip", "route", "add", f"{RELAY_IP}/32", "via", f"{relay_prefix}.1")

    def set_link(self, path, active):
        # Apply the cut at both ends of the emulated wire, including packets buffered by the Windows hops.
        for role in (f"near-{path}", f"far-{path}"):
            self.cmd(role, "tc", "qdisc", "replace", "dev", "wire", "root", "netem", "loss", "0%" if active else "100%")
        super().set_link(path, active)

    def ready_event(self, process, log, kind="ready", match=lambda _event: True, *, seconds=15):
        result = None

        def check():
            nonlocal result
            log_path = self.directory / log
            if process.poll() is not None:
                raise RuntimeError(f"{log} exited before {kind}: {log_path.read_text(errors='replace')}")
            result = next((event for event in event_lines(log_path) if event.get("kind") == kind and match(event)), None)
            return result is not None

        self.wait_for(check, f"{kind} event in {log}", seconds=seconds)
        return result

    def windows_network(self):
        require(run("wslinfo", "--networking-mode") == "nat", "The Windows lab uses WSL 2 NAT networking")
        routes = json.loads(run("ip", "-j", "-4", "route", "show", "default"))
        require(len(routes) == 1 and "gateway" in routes[0], "Expected one WSL NAT default route")
        route = routes[0]
        addresses = json.loads(run("ip", "-j", "-4", "address", "show", "dev", route["dev"]))[0]["addr_info"]
        guest = next(item["local"] for item in addresses if item["scope"] == "global")
        return route["gateway"], guest

    def start_transit(self):
        host, guest = self.host_address, self.guest_address
        adapters = json.loads(run("pwsh.exe", "-NoProfile", "-NonInteractive", "-File", windows_path(BRIDGE_SCRIPT),
                                  "-ListAdapters", "-AsJson"))
        selected = {}
        for path, address in (("a", LOOPBACK), ("b", host)):
            selected[path] = next((adapter for adapter in adapters if adapter["Status"] == "Up"
                                   and address in adapter["IPv4"]), None)
            require(selected[path] is not None, f"Missing the Windows test adapter for WAN {path.upper()}")
        self.report["windows_uplinks"] = {path: {"name": adapter["Name"], "index": adapter["Index"]}
                                           for path, adapter in selected.items()}
        configs = []
        for path, (prefix, _, _) in WAN.items():
            token = secrets.token_hex(32)
            near = self.directory / f"near-{path}.json"
            near.write_text(json.dumps({"namespace": self.names[f"near-{path}"], "windowsListen": f"{guest}:0",
                                        "windowsAddress": host, "gatewayListen": f"{RELAY_IP}:{RELAY_PORT}",
                                        "gatewayPeer": f"{prefix}.1:{RELAY_PORT}", "token": token}), encoding="utf-8")
            near_log, far_log = f"near-{path}.log", f"far-{path}.log"
            helper = self.start_process((sys.executable, "-B", "-m", "systemwide.gateway.uplink_path", "--config", str(near)),
                                        logfile=near_log)
            ingresses = self.ready_event(helper, near_log)
            relay = self.start_process((sys.executable, "-B", "-m", "systemwide.lab.windows_forward", "relay",
                                        "--windows-listen", f"{guest}:0", "--windows-address", host,
                                        "--relay-listen", f"{self.relay_network[path]}.2:{RELAY_PORT}",
                                        "--relay-peer", f"{RELAY_IP}:{RELAY_PORT}", "--namespace", self.names[f"far-{path}"]),
                                       logfile=far_log)
            relay_endpoint = self.ready_event(relay, far_log)["listen"]
            if path == "a":
                log = "windows-loopback-relay.log"
                self.loopback_relay = self.start_process(("node.exe", windows_path(LOOPBACK_RELAY), host,
                                                          str(relay_endpoint[0]), str(relay_endpoint[1])),
                                                         logfile=log, stdin=subprocess.PIPE)
                relay_endpoint = self.ready_event(self.loopback_relay, log)["listen"]
            configs.append({"name": path, "adapterId": selected[path]["AdapterId"], "gatewayListen": f"{host}:0",
                            "gatewayPeer": endpoint(ingresses["windows"]), "gatewayToken": token,
                            "relay": endpoint(relay_endpoint)})
        configuration = self.directory / "windows-paths.json"
        configuration.write_text(json.dumps(configs), encoding="utf-8")
        log = self.bridge_log
        self.bridge = self.start_process(("pwsh.exe", "-NoProfile", "-NonInteractive", "-File", windows_path(BRIDGE_SCRIPT),
                                         "-Configuration", windows_path(configuration), "-CancelSignal",
                                         ntpath.join(windows_path(self.directory), self.stop_file.name)), logfile=log)
        for path in WAN:
            binding = self.ready_event(self.bridge, log, "bound", lambda event: event["path"] == path)
            require(binding["data"]["Index"] == selected[path]["Index"], f"Unexpected Windows pin on WAN {path.upper()}")

    def start_ingress(self, role, address):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
            listener.bind((self.guest_address, 0))
            listener.listen(16)
            fd = listener.fileno()
            log = f"https-ingress-{role}-{address.replace(':', '_')}.log"
            process = self.start_process(self.in_ns(role, sys.executable, "-B", "-m", "systemwide.lab.windows_forward", "tcp",
                                                     "--listen-fd", str(fd), "--origin", address,
                                                     "--windows-address", self.host_address),
                                         logfile=log, pass_fds=(fd,))
            self.ports[(role, address)] = self.ready_event(process, log)["listen"][1]

    def download_command(self, label, address, role, destination):
        return self.curl_command("curl.exe", label, (self.guest_address, self.ports[(role, address)]),
                                 windows_path(self.directory / "origin.crt"),
                                 ntpath.join(windows_path(self.directory), destination.name))

    def bridge_snapshot(self):
        log = self.directory / self.bridge_log
        return {event["path"]: event for event in event_lines(log) if event.get("kind") == "counters"}

    def download(self, label, address=ORIGIN_V4, drop=None, role="client", standby=None, *, restore=None):
        self.wait_for(lambda: len(self.bridge_snapshot()) == len(WAN), "initial Windows uplink counters")
        before = self.bridge_snapshot()
        result = super().download(label, address, drop, role, standby, restore=restore)
        at_completion = self.bridge_snapshot()
        after = {}

        def sampled_after_completion():
            after.update(self.bridge_snapshot())
            return all(after[path]["utc"] != at_completion[path]["utc"] for path in WAN)

        self.wait_for(sampled_after_completion, "post-download Windows uplink counters")
        result["windows_uplink_delta"] = {path: {key: value - before[path]["data"][key]
                                               for key, value in after[path]["data"].items()} for path in WAN}
        if label.startswith("both_links_") and not restore and result["bytes"]:
            for path, counters in result["windows_uplink_delta"].items():
                require(counters["toGatewayBytes"] > result["bytes"] // 10,
                        f"Windows WAN {path.upper()} did not carry a material share of the HTTPS connection")
        return result

    def exercise(self, trials):
        self.report["client"] = self.client_version()
        self.setup()
        self.start_transit()
        self.start_tunnel()
        self.wait_for_both_paths()
        self.start_client_access()
        for version, address in (("ipv4", ORIGIN_V4), ("ipv6", ORIGIN_V6)):
            self.wait_for(lambda: self.udp_ready(address), f"{version} UDP through the Windows uplinks")
        self.report["udp_echo_bytes_by_ip_version"] = {"ipv4": 1200, "ipv6": 1200}
        self.measure(trials)
        self.report["bonded_path_status"] = self.path_status()
        self.test_failover()
        self.check_requests()
        for request in self.report["origin_requests"]:
            case = request["path"].removeprefix("/file/")
            expected = self.expected_origin_peer(case)
            require(request["peer"] == expected, f"Unexpected origin client for {case}: {request['peer']}")
        events = event_lines(self.directory / self.bridge_log)
        for path in WAN:
            stats = [event["data"] for event in events if event["path"] == path and event["kind"] == "counters"]
            require(stats and stats[-1]["toGatewayBytes"] >= 1024 * 1024, f"Insufficient Windows RX on WAN {path.upper()}")
            peers = event_lines(self.directory / f"far-{path}.log")
            require(any(event.get("kind") == "windows_peer" for event in peers), f"No relay traffic on WAN {path.upper()}")
        require(self.report["gain_over_faster_single_path_pct"] >= 20,
                "Bonded Windows throughput fell below the 20% local target")

    def client_version(self):
        return run("curl.exe", "--version").splitlines()[0]

    def start_client_access(self):
        for role, address in (("client", ORIGIN_V4), ("client", ORIGIN_V6), ("baseline", DIRECT_ORIGIN)):
            self.start_ingress(role, address)

    def expected_origin_peer(self, case):
        if case.startswith("direct_"):
            return "::ffff:198.18.5.1"
        return "2001:db8:1::2" if case in ("drop_a_mid_transfer", "both_links_drop_restore_a") else "::ffff:198.18.1.2"

    def stop(self):
        try:
            if self.bridge is not None and self.bridge.poll() is None:
                self.stop_file.touch()
                try:
                    self.bridge.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    pass
            if self.loopback_relay is not None:
                self.loopback_relay.stdin.close()
                try:
                    self.loopback_relay.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    pass
        finally:
            super().stop()
            self.report["windows_bridge_events"] = event_lines(self.directory / self.bridge_log)
            self.report["relay_path_events"] = {path: event_lines(self.directory / f"far-{path}.log") for path in WAN}


if __name__ == "__main__":
    main(WindowsLab, windows=True)
