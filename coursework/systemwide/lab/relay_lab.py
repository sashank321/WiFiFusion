import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from .routed_lab import APP_V4, APP_V6, ROLES, RoutedLab
from .run import Lab, ORIGIN_V4, ORIGIN_V6, RELAY_IP, main, require
from .windows_lab import ROOT


BLOCKED_DESTINATION = "198.18.20.2"
RELAY_TUNNEL_IP = "198.18.10.2"


class RelayLab(RoutedLab):
    client_addresses = (APP_V4, APP_V6)

    def __init__(self, glorytun, directory, report):
        super().__init__(glorytun, directory, report)
        bundled = ROOT / "work" / "systemwide-tools" / "nftables" / "usr"
        self.nft = shutil.which("nft") or str(bundled / "sbin" / "nft")
        require(Path(self.nft).is_file(), "nft is needed for the NAT relay lab")
        self.nft_env = os.environ.copy()
        if self.nft.startswith(str(bundled)):
            libraries = str(bundled / "lib" / "x86_64-linux-gnu")
            self.nft_env["LD_LIBRARY_PATH"] = os.pathsep.join(filter(None, (libraries, self.nft_env.get("LD_LIBRARY_PATH"))))
        self.relay_process = None
        self.relay_table = None
        self.relay_secret = None

    def nft_command(self, *args):
        return subprocess.run(self.in_ns("relay", self.nft, *args), env=self.nft_env, text=True, capture_output=True)

    def start_relay(self, keyfile):
        # Only the relay's translated source and the direct baseline are locally reachable from the origin.
        self.cmd("origin", "ip", "route", "delete", "default")
        self.cmd("origin", "ip", "-6", "route", "delete", "default")
        self.nft_command("add", "table", "inet", "unrelated_test").check_returncode()
        self.relay_secret = tempfile.TemporaryDirectory(prefix="fdbt-relay-secret-")
        private = Path(self.relay_secret.name) / "key"
        private.touch(mode=0o600, exist_ok=False)
        private.write_bytes(keyfile.read_bytes())
        device = self.tunnel["relay"]
        config = self.directory / "relay.json"
        config.write_text(json.dumps({"tunnelInterface": device, "egressInterface": "origin", "listenAddress": RELAY_IP,
                                      "listenPort": 65003, "keyFile": str(private), "tunnelIPv4": f"{RELAY_TUNNEL_IP}/30",
                                      "tunnelIPv6": "2001:db8:10::2/64", "gatewayIPv4": "198.18.10.1",
                                      "gatewayIPv6": "2001:db8:10::1", "clientIPv4": self.client_addresses[0],
                                      "clientIPv6": self.client_addresses[1],
                                      "egressIPv4Cidr": f"{ORIGIN_V4}/32", "egressIPv6Cidr": f"{ORIGIN_V6}/128"}), encoding="utf-8")
        log = "relay.log"
        self.relay_process = self.start_process(self.in_ns("relay", sys.executable, "-B", "-m", "systemwide.gateway.relay",
                                                           "--config", str(config), "--glorytun", self.glorytun, "--nft", self.nft),
                                                 logfile=log, env=self.nft_env)
        ready = self.ready_event(self.relay_process, log)
        self.relay_table = ready["firewall_table"]
        self.report["egress_relay"] = ready

    def relay_has_return_route(self):
        return True

    def expected_origin_peer(self, case):
        if case.startswith("direct_"):
            return "::ffff:198.18.5.1"
        return "2001:db8:4::1" if case in ("drop_a_mid_transfer", "both_links_drop_restore_a") else "::ffff:198.18.4.1"

    def relay_counters(self):
        result = self.nft_command("-j", "list", "counters", "table", "inet", self.relay_table)
        result.check_returncode()
        return {entry["counter"]["name"]: entry["counter"]["packets"]
                for entry in json.loads(result.stdout)["nftables"] if "counter" in entry}

    def require_block(self, address, counter, role):
        before = self.relay_counters()[counter]
        try:
            Lab.udp_echo(self, address, role)
        except subprocess.CalledProcessError:
            pass
        else:
            raise AssertionError(f"Unexpected response to blocked probe for {address}")
        require(self.relay_counters()[counter] > before, f"Probe for {address} did not hit the relay filter")

    def exercise(self, trials):
        super().exercise(trials)
        self.require_block(ORIGIN_V4, "blocked_forward", "client")
        # Route the two unauthorized test destinations to the relay so the relay must enforce the denial.
        self.cmd("relay", "ip", "address", "add", "198.18.20.1/30", "dev", "origin")
        self.cmd("origin", "ip", "address", "add", f"{BLOCKED_DESTINATION}/30", "dev", "lan")
        self.cmd("gateway", "ip", "route", "add", f"{BLOCKED_DESTINATION}/32", "via", RELAY_TUNNEL_IP)
        peer = self.cmd("routed", self.wg, "show", ROLES["routed"], "peers")
        extras = (f"{BLOCKED_DESTINATION}/32", f"{RELAY_TUNNEL_IP}/32")
        prefixes = (f"{ORIGIN_V4}/32", f"{ORIGIN_V6}/128", *extras)
        self.cmd("routed", self.wg, "set", ROLES["routed"], "peer", peer, "allowed-ips", ",".join(prefixes))
        for prefix in extras:
            self.cmd("routed", "ip", "route", "add", prefix, "dev", ROLES["routed"])
        self.require_block(BLOCKED_DESTINATION, "blocked_forward", "routed")
        self.require_block(RELAY_TUNNEL_IP, "blocked_local", "routed")
        self.report["relay_filter_packets"] = self.relay_counters()
        require(all(self.report["relay_filter_packets"][name] > 0 for name in
                    ("from_client4", "from_client6", "to_client4", "to_client6")), "Missing dual-stack NAT traffic counters")

    def stop(self):
        try:
            if self.relay_process is not None and self.relay_process.poll() is None:
                self.relay_process.terminate()
                require(self.relay_process.wait(timeout=8) == 0, "Relay process failed during cleanup")
            if self.relay_table is not None:
                remaining = self.nft_command("list", "table", "inet", self.relay_table)
                require(remaining.returncode != 0, "The relay firewall table remains active")
                self.nft_command("list", "table", "inet", "unrelated_test").check_returncode()
                require(not self.interface_exists("relay", self.tunnel["relay"]), "The relay tunnel interface remains active")
                self.report["relay_cleanup_verified"] = True
        finally:
            super().stop()
            if self.relay_secret:
                self.relay_secret.cleanup()


if __name__ == "__main__":
    main(RelayLab, windows=True)
