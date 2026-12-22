import configparser
import json
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from .relay_lab import RelayLab
from .routed_lab import ROLES, RoutedLab
from .run import RELAY_IP, WAN, main, require, run
from .windows_lab import BRIDGE_SCRIPT, LOOPBACK, LOOPBACK_RELAY, windows_path
from systemwide.gateway.windows_gateway import APP_TABLE, Gateway, INTERNET_PREFIXES, windows_command, WINDOWS_PEER


class SimulatedGateway(Gateway):
    def __init__(self, *args):
        super().__init__(*args)
        self.underlay_relay = {}

    def windows_relay_endpoint(self, path):
        return self.underlay_relay[path]


class GatewayLab(RelayLab):
    client_addresses = ("10.77.1.2", "fd77:2::2")
    bridge_log = "bridge.log"

    def __init__(self, glorytun, directory, report):
        super().__init__(glorytun, directory, report)
        self.production = None
        self.keys = None

    def start_transit(self):
        records = json.loads(run(*windows_command(BRIDGE_SCRIPT, "-ListAdapters", "-AsJson")))
        private = {address: next(adapter for adapter in records if adapter["Status"] == "Up" and address in adapter["IPv4"])
                   for address in (LOOPBACK, self.host_address)}
        self.keys = tempfile.TemporaryDirectory(prefix="fdbt-gateway-lab-")
        key = Path(self.keys.name) / "glorytun.key"
        key.touch(mode=0o600, exist_ok=False)
        key.write_text(run(self.glorytun, "keygen") + "\n", encoding="ascii")
        config = {"relayAddress": RELAY_IP, "relayPort": 65003, "keyFile": str(key), "gatewayIPv4": "198.18.10.1/30",
                  "gatewayIPv6": "2001:db8:10::1/64", "relayIPv4": "198.18.10.2", "relayIPv6": "2001:db8:10::2",
                  "ingressIPv4": "10.77.1.1", "ingressIPv6": "fd77:2::1", "clientIPv4": self.client_addresses[0],
                  "clientIPv6": self.client_addresses[1], "dnsIPv4": "1.1.1.1", "dnsIPv6": "2606:4700:4700::1111",
                  "paths": [{"adapterId": private[address]["AdapterId"], "rxMbps": WAN[path][1], "txMbps": WAN[path][1]}
                            for path, address in (("a", LOOPBACK), ("b", self.host_address))]}
        gateway = SimulatedGateway(config, self.glorytun, self.wg, self.directory)
        self.production = gateway
        gateway.set_up_namespaces()
        self.names["gateway"] = gateway.names["gateway"]
        self.tunnel["gateway"] = gateway.tunnel
        for path in WAN:
            self.names[f"near-{path}"] = gateway.names[path]
            self.set_link(path, True)
            prefix = self.relay_network[path]
            log = f"far-{path}.log"
            child = self.start_process((sys.executable, "-B", "-m", "systemwide.lab.windows_forward", "relay",
                                        "--windows-listen", f"{self.guest_address}:0", "--windows-address", self.host_address,
                                        "--relay-listen", f"{prefix}.2:65003", "--relay-peer", f"{RELAY_IP}:65003",
                                        "--namespace", self.names[f"far-{path}"]), logfile=log)
            relay = self.ready_event(child, log)["listen"]
            if path == "a":
                shim = "windows-loopback-relay.log"
                self.loopback_relay = self.start_process(("node.exe", windows_path(LOOPBACK_RELAY), self.host_address,
                                                          relay[0], str(relay[1])), logfile=shim, stdin=subprocess.PIPE)
                relay = self.ready_event(self.loopback_relay, shim)["listen"]
            gateway.underlay_relay[path] = f"{relay[0]}:{relay[1]}"
        gateway.start_bridge()

    def start_tunnel(self):
        self.start_relay(self.production.key)
        self.production.start_glorytun()

    def start_client_access(self):
        profile = self.production.start_wireguard()
        result = json.loads(run(*windows_command(WINDOWS_PEER, "-ValidateInternet", "-Gateway", self.guest_address), input=profile))
        require(result.get("destinations") == list(INTERNET_PREFIXES), "The Windows profile validator returned unexpected routes")
        self.report["windows_profile_validation"] = result
        path = Path(self.keys.name) / "fdbt.conf"
        path.touch(mode=0o600, exist_ok=False)
        path.write_text(profile, encoding="ascii")
        parsed = configparser.ConfigParser()
        parsed.read_string(profile)
        key = Path(self.keys.name) / "app.key"
        key.touch(mode=0o600, exist_ok=False)
        key.write_text(parsed["Interface"]["PrivateKey"] + "\n", encoding="ascii")
        strip_tool = shutil.which("wg-quick") or str(Path(self.wg).with_name("wg-quick"))
        stripped = Path(self.keys.name) / "wireguard.conf"
        stripped.touch(mode=0o600, exist_ok=False)
        stripped.write_text(run(strip_tool, "strip", str(path)) + "\n", encoding="ascii")
        self.setup_device("routed", *self.client_addresses, key, publish_on_host=True)
        subprocess.run(self.in_ns("routed", self.wg, "setconf", ROLES["routed"], str(stripped)),
                       check=True, stderr=subprocess.DEVNULL)
        prefixes = self.cmd("routed", self.wg, "show", ROLES["routed"], "allowed-ips").split()[1:]
        require(set(prefixes) == set(INTERNET_PREFIXES), "The test application did not receive both families' Internet routes")
        for destination in prefixes:
            family = "-6" if ":" in destination else "-4"
            self.cmd("routed", "ip", family, "route", "add", destination, "dev", ROLES["routed"])

    def test_failover(self):
        super().test_failover()
        self.set_link("b", True)
        self.wait_for_both_paths()
        for role in ("gateway", "relay"):
            self.cmd(role, "tc", "qdisc", "replace", "dev", "wan-b", "parent", "1:1", "handle", "10:",
                     "netem", "delay", "35ms")
        baseline = self.download("latency_policy_both_active")
        gateway = self.production
        backup = f"{self.relay_network['b']}.2"

        def peer_matches(state):
            relay = self.cmd("relay", self.glorytun, "path", "dev", self.tunnel["relay"])
            return any(fields[1] == state and fields[7] == backup
                       for fields in map(str.split, relay.splitlines()) if len(fields) >= 8 and fields[0] == "path")

        def wait_for_policy(state):
            outcome = None

            def check():
                nonlocal outcome
                paths = gateway.path_status(self.path_status())
                gateway.adjust_path_latency(paths)
                if paths.get("b", {}).get("state") == state and peer_matches(state):
                    outcome = paths
                    return True
                time.sleep(1)
                return False

            self.wait_for(check, f"the gateway and relay to agree on WAN B's {state} state", seconds=25)
            return outcome

        standby = wait_for_policy("BACKUP")
        guarded = self.download("latency_policy_standby")
        require(guarded["wan_bytes"]["b"]["rx"] < guarded["bytes"] // 20, "The backup carried traffic with the primary healthy")
        require(guarded["goodput_mbps"] >= self.report["median_goodput_mbps"]["only_a"] * 0.8,
                "Automatic standby did not recover primary-path throughput")
        self.download("latency_policy_standby_failover", drop="a", standby="b")
        self.set_link("a", True)
        for role in ("gateway", "relay"):
            self.cmd(role, "tc", "qdisc", "delete", "dev", "wan-b", "root")
        self.set_link("b", True)
        rejoined = wait_for_policy("UP")
        restored = self.download("latency_policy_bonding_restored")
        for path in WAN:
            require(restored["wan_bytes"][path]["rx"] > restored["bytes"] // 10,
                    f"WAN {path.upper()} did not carry a material share after bonding resumed")
        events = [event for event in gateway.log_events("uplinks") if event.get("kind") == "uplink_latency_policy"]
        require([(event["path"], event["mode"]) for event in events] == [("b", "backup"), ("b", "up")],
                "The session log did not record the two expected mode changes")
        self.report["latency_policy"] = {"added_rtt_ms": 70, "always_bonded_mbps": baseline["goodput_mbps"],
                                         "standby_mbps": guarded["goodput_mbps"], "rejoined_mbps": restored["goodput_mbps"],
                                         "standby_path_status": standby, "rejoined_path_status": rejoined,
                                         "events": events}

    def exercise(self, trials):
        RoutedLab.exercise(self, trials)
        gateway = self.production
        # The IPv4 transport already has a host route. Add an IPv6 fixture route on the same WAN.
        fixture = "2001:db8:ffff::10"
        gateway.cmd("gateway", "ip", "-6", "route", "add", f"{fixture}/128", "dev", "wan-a")
        queries = [("ip", family, "route", "get", address, "from", client, "iif", gateway.ingress)
                   for family, address, client in zip(("-4", "-6"), (RELAY_IP, fixture), self.client_addresses)]
        for query in queries:
            selected = gateway.cmd("gateway", *query)
            require(f"dev {gateway.tunnel}" in selected, f"The application escaped onto a transport route: {selected}")
        process = gateway.children["glorytun"]
        process.terminate()
        process.wait(timeout=5)
        for query in queries:
            after = subprocess.run(gateway.inside("gateway", *query), capture_output=True, text=True)
            require(after.returncode != 0 and "unreachable default" in
                    gateway.cmd("gateway", "ip", query[1], "route", "show", "table", APP_TABLE),
                    f"The application still had an IPv{query[1][1]} route after the TUN was removed")
        self.report["application_route_fail_closed"] = {"ipv4": True, "ipv6": True}

    def stop(self):
        try:
            if self.production is not None:
                self.production.close()
        finally:
            try:
                super().stop()
            finally:
                if self.keys:
                    self.keys.cleanup()


if __name__ == "__main__":
    main(GatewayLab, windows=True)
