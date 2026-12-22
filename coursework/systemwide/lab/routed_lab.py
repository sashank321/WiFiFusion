import os
import shutil
import tempfile
from pathlib import Path

from .run import Lab, ORIGIN_V4, ORIGIN_V6, main, require, run
from .windows_lab import ROOT, WindowsLab


APP_V4 = "198.18.11.2"
APP_V6 = "2001:db8:11::2"
ROLES = {"client": "wg-ingress", "routed": "wg-app"}


class RoutedLab(WindowsLab):
    def __init__(self, glorytun, directory, report):
        super().__init__(glorytun, directory, report)
        prefix = self.names["gateway"].removesuffix("-gateway")
        for role in ("routed", "wg-underlay"):
            self.names[role] = f"{prefix}-{role}"
        bundled = ROOT / "work" / "systemwide-tools" / "wireguard" / "usr" / "bin" / "wg"
        self.wg = shutil.which("wg") or str(bundled)
        require(Path(self.wg).is_file(), "The Linux WireGuard control executable (wg) is required")

    def setup_device(self, role, ipv4, ipv6, key_file, *, publish_on_host=False):
        device = ROLES[role]
        # The WireGuard socket stays in the namespace where the device was created, even after the device moves.
        if publish_on_host:
            temporary = f"fw{os.getpid()}{role[0]}"
            run("ip", "link", "add", temporary, "type", "wireguard")
            try:
                run("ip", "link", "set", temporary, "netns", self.names[role])
            except BaseException:
                run("ip", "link", "delete", temporary)
                raise
            self.cmd(role, "ip", "link", "set", temporary, "name", device)
        else:
            self.cmd("wg-underlay", "ip", "link", "add", device, "type", "wireguard")
            self.cmd("wg-underlay", "ip", "link", "set", device, "netns", self.names[role])
        self.cmd(role, "ip", "link", "set", device, "mtu", "1280")
        self.cmd(role, self.wg, "set", device, "private-key", str(key_file), "listen-port", "0")
        self.address(role, device, f"{ipv4}/32", f"{ipv6}/128")
        port = self.cmd(role, self.wg, "show", device, "listen-port")
        require(int(port) > 0, f"WireGuard peer {role} has no UDP port")
        return port

    def start_client_access(self):
        self.report["wireguard"] = run(self.wg, "--version")
        peers = {}
        with tempfile.TemporaryDirectory(prefix="fdbt-lab-wireguard-") as directory:
            addresses = {"client": ("198.18.11.1", "2001:db8:11::1"), "routed": (APP_V4, APP_V6)}
            for role, (ipv4, ipv6) in addresses.items():
                private = run(self.wg, "genkey") + "\n"
                key_file = Path(directory) / role
                with key_file.open("x", encoding="ascii") as key:
                    key_file.chmod(0o600)
                    key.write(private)
                peers[role] = (run(self.wg, "pubkey", input=private), self.setup_device(role, ipv4, ipv6, key_file))
        for role, peer, addresses in (("client", "routed", (APP_V4, APP_V6)),
                                      ("routed", "client", (ORIGIN_V4, ORIGIN_V6))):
            public, port = peers[peer]
            route4, route6 = f"{addresses[0]}/32", f"{addresses[1]}/128"
            self.cmd(role, self.wg, "set", ROLES[role], "peer", public, "endpoint", f"127.0.0.1:{port}",
                     "allowed-ips", f"{route4},{route6}")
            self.add_wireguard_routes(role, route4, route6)
        self.forward_routed_client()

    def add_wireguard_routes(self, role, route4, route6):
        self.cmd(role, "ip", "route", "add", route4, "dev", ROLES[role])
        self.cmd(role, "ip", "-6", "route", "add", route6, "dev", ROLES[role])

    def forward_routed_client(self):
        self.cmd("client", "sysctl", "-qw", "net.ipv4.ip_forward=1", "net.ipv6.conf.all.forwarding=1")
        return_hops = [("gateway", "198.18.1.2", "2001:db8:1::2")]
        if not self.relay_has_return_route():
            return_hops.append(("relay", "198.18.10.1", "2001:db8:10::1"))
        for role, via4, via6 in return_hops:
            self.cmd(role, "ip", "route", "add", f"{APP_V4}/32", "via", via4)
            self.cmd(role, "ip", "-6", "route", "add", f"{APP_V6}/128", "via", via6)

    def relay_has_return_route(self):
        return False

    def client_version(self):
        return run("curl", "--version").splitlines()[0]

    def download_command(self, label, address, role, destination):
        return Lab.download_command(self, label, address, "routed" if role == "client" else role, destination)

    def udp_echo(self, address, role="routed"):
        return super().udp_echo(address, role)

    def expected_origin_peer(self, case):
        if case.startswith("direct_"):
            return "::ffff:198.18.5.1"
        return APP_V6 if case in ("drop_a_mid_transfer", "both_links_drop_restore_a") else f"::ffff:{APP_V4}"

    def exercise(self, trials):
        require(shutil.which("curl"), "The Linux curl executable is required")
        super().exercise(trials)
        self.record_wireguard("routed")

    def record_wireguard(self, role):
        device = ROLES[role]
        handshake = self.cmd(role, self.wg, "show", device, "latest-handshakes").split()[-1]
        _, rx, tx = self.cmd(role, self.wg, "show", device, "transfer").split()
        payload = rx if role == "routed" else tx
        require(int(handshake) > 0 and int(payload) > self.report["fixture_bytes"], "WireGuard did not carry the routed traffic")
        self.report["wireguard_ingress"] = {"latest_handshake_epoch_s": int(handshake),
                                            "received_bytes": int(rx), "sent_bytes": int(tx), "observed_at": role}


if __name__ == "__main__":
    main(RoutedLab, windows=True)
