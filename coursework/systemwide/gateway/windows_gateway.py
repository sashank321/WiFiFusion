import argparse
import errno
import ipaddress
import json
import os
import re
import secrets
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

from .relay import command, event, require


ROOT = Path(__file__).resolve().parents[2]
WINDOWS_BRIDGE = ROOT / "systemwide" / "windows" / "uplink_bridge.ps1"
WINDOWS_PEER = ROOT / "systemwide" / "windows" / "routed_peer.ps1"
INTERNET_PREFIXES = ("0.0.0.0/1", "128.0.0.0/1", "::/1", "8000::/1")
APP_TABLE = "220"
GLORYTUN_PORT = "65003"
STANDBY_GAP_MS = 50
REJOIN_GAP_MS = 20
STANDBY_SAMPLES = 3
REJOIN_SAMPLES = 5


def windows_path(path):
    return command("wslpath", "-aw", str(path))


def windows_command(script, *args):
    return (windows_powershell(), "-NoProfile", "-NonInteractive", "-File", windows_path(script), *args)


def windows_powershell():
    return os.environ.get("FDBT_WINDOWS_PWSH") or "pwsh.exe"


def event_lines(path):
    try:
        lines = path.read_text(encoding="utf-8-sig", errors="replace").splitlines(keepends=True)
    except OSError as error:
        # A WSL-mounted Windows log can be briefly unreadable while its writer is still active.
        if error.errno in (errno.ENOENT, errno.ENODATA, errno.EAGAIN):
            return []
        raise
    return [json.loads(line) for line in lines if line.startswith("{") and line.endswith("\n")]


def config_from_file(path):
    config = json.loads(path.read_text(encoding="utf-8-sig"))
    require(len(config["paths"]) == 2, "Define exactly two Windows uplinks")
    adapters = [uuid.UUID(path["adapterId"]) for path in config["paths"]]
    require(len(set(adapters)) == 2, "The two uplinks must use distinct Windows adapters")
    endpoint = ipaddress.IPv4Address(config["relayAddress"])
    require(endpoint.is_global and not endpoint.is_multicast, "Use the relay's public IPv4 endpoint")
    port = config["relayPort"]
    require(type(port) is int and 1 <= port <= 65535, "Invalid relay UDP port")
    for path in config["paths"]:
        for label in ("txMbps", "rxMbps"):
            rate = path[label]
            require(type(rate) in (int, float) and 0 < rate <= 10000, "Enter positive measured uplink rates in Mbps")
    return config


def read_wsl_network():
    require(command("wslinfo", "--networking-mode") == "nat", "The Windows gateway requires WSL NAT networking")
    routes = json.loads(command("ip", "-j", "-4", "route", "show", "default"))
    require(len(routes) == 1 and "gateway" in routes[0], "Expected one active WSL NAT default route")
    addresses = json.loads(command("ip", "-j", "-4", "address", "show", "dev", routes[0]["dev"]))[0]["addr_info"]
    guests = [address["local"] for address in addresses if address["scope"] == "global"]
    require(len(guests) == 1, "Expected one active WSL NAT IPv4 address")
    return routes[0]["gateway"], guests[0]


class Gateway:
    def __init__(self, config, glorytun, wg, directory):
        self.config = config
        self.glorytun = glorytun
        self.wg = wg
        self.directory = directory
        self.relay = config["relayAddress"]
        self.relay_port = str(config["relayPort"])
        self.dns = [ipaddress.ip_address(config[f"dnsIPv{version}"]) for version in (4, 6)]
        require(all(address.version == version and address.is_global and not address.is_multicast
                    for version, address in zip((4, 6), self.dns)), "Provide a public DNS resolver for each IP family")
        require(str(self.dns[0]) != self.relay, "The DNS resolver must be routed through the tunnel")
        self.addresses = []
        for version in (4, 6):
            gateway = ipaddress.ip_interface(config[f"gatewayIPv{version}"])
            remote = ipaddress.ip_address(config[f"relayIPv{version}"])
            client = ipaddress.ip_address(config[f"clientIPv{version}"])
            ingress = ipaddress.ip_address(config[f"ingressIPv{version}"])
            require(gateway.version == remote.version == client.version == ingress.version == version,
                    "Keep the gateway, relay, ingress, and client addresses in the matching IP family")
            require(remote in gateway.network and remote != gateway.ip and client not in gateway.network and
                    ingress not in gateway.network and ingress != client, "Use separate tunnel and WireGuard address ranges")
            valid_networks = ((ipaddress.ip_network("10.0.0.0/8"), ipaddress.ip_network("172.16.0.0/12"),
                               ipaddress.ip_network("192.168.0.0/16")) if version == 4 else (ipaddress.ip_network("fd00::/8"),))
            require(all(any(address in network for network in valid_networks) for address in (client, ingress)),
                    "Use private addresses for the Windows and WSL WireGuard peers")
            self.addresses.append((version, gateway, remote, client, ingress))
        self.key = Path(config["keyFile"]).resolve()
        require(self.key.is_file() and self.key.stat().st_mode & 0o077 == 0, "Protect the Glorytun key file with mode 0600")
        require(re.fullmatch(rb"[0-9a-fA-F]{64}\s*", self.key.read_bytes()), "Expected a Glorytun key file")
        self.host, self.guest = read_wsl_network()
        prefix = f"fb{os.getpid()}"
        self.names = {role: f"{prefix}-{role}" for role in ("gateway", "a", "b")}
        self.tunnel = f"gt{os.getpid()}"
        self.ingress = f"wg{os.getpid()}"
        self.paths = [dict(path, name=name, prefix=f"198.18.{number}", table=str(101 + index))
                      for index, (path, name, number) in enumerate(zip(config["paths"], ("a", "b"), (2, 3)))]
        self.namespaces = []
        self.children = {}
        self.windows_peer = None
        self.stop_file = directory / "shutdown"
        self.heartbeat = directory / "heartbeat"
        self.uplink_log = directory / "uplinks.log"
        self.stopping = False
        self.latency_candidate = None
        self.latency_samples = 0

    def inside(self, role, *args):
        return ("ip", "netns", "exec", self.names[role], *args)

    def cmd(self, role, *args):
        return command(*self.inside(role, *args))

    def start(self, name, args, **kwargs):
        log = self.directory / (name + ".log")
        with log.open("w") as output:
            self.children[name] = subprocess.Popen(args, stdout=output, stderr=subprocess.STDOUT, **kwargs)

    def log_events(self, name):
        return event_lines(self.directory / (name + ".log"))

    def observe(self, name, kind, *, timeout=15):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline and not self.stopping:
            if name == "windows":
                self.heartbeat.touch()
            found = next((event for event in reversed(self.log_events(name)) if event.get("kind") == kind), None)
            if found is not None:
                return found
            if self.children[name].poll() is not None:
                raise RuntimeError(f"{name} exited before reporting {kind}. See {self.directory / (name + '.log')}")
            time.sleep(0.1)
        raise TimeoutError(f"Timed out waiting for {kind} from {name}")

    def set_up_namespaces(self):
        for role, name in self.names.items():
            command("ip", "netns", "add", name)
            self.namespaces.append(name)
            self.cmd(role, "ip", "link", "set", "lo", "up")
        self.cmd("gateway", "sysctl", "-qw", "net.ipv4.ip_forward=1", "net.ipv6.conf.all.forwarding=1",
                 "net.ipv4.conf.all.rp_filter=0", "net.ipv4.conf.default.rp_filter=0")
        for path in self.paths:
            role, prefix, table = path["name"], path["prefix"], path["table"]
            device = f"wan-{role}"
            self.cmd("gateway", "ip", "link", "add", device, "type", "veth", "peer", "name", "wire", "netns", self.names[role])
            for location, link, ip in (("gateway", device, f"{prefix}.1/30"), (role, "wire", f"{prefix}.2/30")):
                self.cmd(location, "ip", "address", "add", ip, "dev", link)
                self.cmd(location, "ip", "link", "set", link, "up")
            self.cmd(role, "ip", "address", "add", f"{self.relay}/32", "dev", "lo")
            self.cmd("gateway", "ip", "route", "add", f"{self.relay}/32", "via", f"{prefix}.2", "dev", device, "onlink",
                     "table", table)
            self.cmd("gateway", "ip", "rule", "add", "from", f"{prefix}.1/32", "lookup", table)
        self.cmd("gateway", "ip", "route", "add", f"{self.relay}/32", "via", f"{self.paths[0]['prefix']}.2", "dev", "wan-a")

    def start_bridge(self):
        paths = []
        for path in self.paths:
            name = path["name"]
            token = secrets.token_hex(32)
            config_file = self.directory / f"uplink-{name}.json"
            config_file.write_text(json.dumps({"namespace": self.names[name], "windowsListen": f"{self.guest}:0",
                                              "windowsAddress": self.host, "gatewayListen": f"{self.relay}:{self.relay_port}",
                                              "gatewayPeer": f"{path['prefix']}.1:{GLORYTUN_PORT}", "token": token}), encoding="utf-8")
            self.start(name, (sys.executable, "-B", "-m", "systemwide.gateway.uplink_path", "--config", str(config_file)))
            listener = self.observe(name, "ready")["windows"]
            paths.append({"name": name, "adapterId": path["adapterId"], "gatewayListen": f"{self.host}:0",
                          "gatewayPeer": f"{listener[0]}:{listener[1]}", "gatewayToken": token,
                          "relay": self.windows_relay_endpoint(name)})
        config_file = self.directory / "bridge.json"
        config_file.write_text(json.dumps(paths), encoding="utf-8")
        self.start("bridge", windows_command(WINDOWS_BRIDGE, "-Configuration", windows_path(config_file),
                                             "-CancelSignal", windows_path(self.directory) + "\\" + self.stop_file.name))

    def windows_relay_endpoint(self, _path):
        return f"{self.relay}:{self.relay_port}"

    def configure_path(self, path, mode):
        self.cmd("gateway", self.glorytun, "path", f"{path['prefix']}.1", "dev", self.tunnel, mode, "rate", "fixed",
                 "tx", str(int(path["txMbps"] * 112_500)), "rx", str(int(path["rxMbps"] * 112_500)), "beat", "150ms")

    def uplink_event(self, kind, **fields):
        fields["utc"] = datetime.now(timezone.utc).isoformat()
        with self.uplink_log.open("a", encoding="utf-8") as log:
            log.write(json.dumps({"kind": kind, **fields}) + "\n")
        event(kind, **fields)

    def path_status(self, output):
        sources = {f"{path['prefix']}.1": path["name"] for path in self.paths}
        status = {}
        for line in output.splitlines():
            fields = line.split()
            if len(fields) >= 11 and fields[0] == "path" and fields[3] in sources:
                state, health, source = fields[1:4]
                status[sources[source]] = {"state": state, "health": health, "source": source, "rttMs": float(fields[10])}
        return status

    def latency_change(self, status):
        if len(status) != len(self.paths) or any(path["health"] != "OK" or path["rttMs"] <= 0 for path in status.values()):
            return None
        faster, slower = sorted(self.paths, key=lambda path: status[path["name"]]["rttMs"])
        fast_status, slow_status = status[faster["name"]], status[slower["name"]]
        gap = slow_status["rttMs"] - fast_status["rttMs"]
        if fast_status["state"] == "BACKUP":
            return faster["name"], "up"
        if slow_status["state"] == "BACKUP" and (gap <= REJOIN_GAP_MS or slower["rxMbps"] > faster["rxMbps"]):
            return slower["name"], "up"
        if (fast_status["state"] == slow_status["state"] == "UP" and gap >= STANDBY_GAP_MS
                and slower["rxMbps"] <= faster["rxMbps"]):
            return slower["name"], "backup"
        return None

    def adjust_path_latency(self, status):
        change = self.latency_change(status)
        if change != self.latency_candidate:
            self.latency_candidate = change
            self.latency_samples = 0
        if change is None:
            return
        self.latency_samples += 1
        name, mode = change
        if self.latency_samples < (STANDBY_SAMPLES if mode == "backup" else REJOIN_SAMPLES):
            return
        path = next(path for path in self.paths if path["name"] == name)
        self.configure_path(path, mode)
        self.uplink_event("uplink_latency_policy", path=name, mode=mode, samples=self.latency_samples,
                          rtt_ms={path_name: item["rttMs"] for path_name, item in status.items()})
        self.latency_samples = 0

    def start_glorytun(self):
        self.start("glorytun", self.inside("gateway", self.glorytun, "bind", "0.0.0.0", GLORYTUN_PORT, "to", self.relay,
                                           self.relay_port, "dev", self.tunnel, "keyfile", str(self.key)))
        deadline = time.monotonic() + 10
        while subprocess.run(self.inside("gateway", "ip", "link", "show", "dev", self.tunnel),
                             capture_output=True).returncode:
            require(self.children["glorytun"].poll() is None and time.monotonic() < deadline, "Glorytun did not create its interface")
            time.sleep(0.1)
        self.cmd("gateway", "ip", "link", "set", self.tunnel, "mtu", "1280", "up")
        for version, gateway, _, _, _ in self.addresses:
            flags = ("nodad",) if version == 6 else ()
            self.cmd("gateway", "ip", f"-{version}", "address", "add", str(gateway), "dev", self.tunnel, *flags)
        self.cmd("gateway", self.glorytun, "set", "dev", self.tunnel, "keepalive", "250ms")
        for path in self.paths:
            self.configure_path(path, "up")
        deadline = time.monotonic() + 25
        healthy_samples = 0
        while time.monotonic() < deadline and not self.stopping:
            status = self.cmd("gateway", self.glorytun, "path", "dev", self.tunnel)
            observed = self.path_status(status)
            both_healthy = len(observed) == len(self.paths) and all(path["health"] == "OK" for path in observed.values())
            healthy_samples = healthy_samples + 1 if both_healthy else 0
            self.adjust_path_latency(observed)
            if healthy_samples >= STANDBY_SAMPLES:
                confirmed = self.cmd("gateway", self.glorytun, "path", "dev", self.tunnel)
                self.uplink_event("uplinks_ready", evidence=confirmed.splitlines())
                return
            require(self.children["bridge"].poll() is None, "The Windows adapter bridge exited during startup")
            time.sleep(1 if both_healthy else 0.2)
        raise TimeoutError("Both uplinks did not reach the configured relay. Windows routes were not installed.")

    def start_wireguard(self):
        server_private = command(self.wg, "genkey")
        client_private = command(self.wg, "genkey")
        public = command(self.wg, "pubkey", source=server_private + "\n")
        client_public = command(self.wg, "pubkey", source=client_private + "\n")
        command("ip", "link", "add", self.ingress, "type", "wireguard")
        try:
            command("ip", "link", "set", self.ingress, "netns", self.names["gateway"])
        except BaseException:
            command("ip", "link", "delete", self.ingress)
            raise
        cidrs = [f"{client}/{client.max_prefixlen}" for _, _, _, client, _ in self.addresses]
        with tempfile.TemporaryDirectory(prefix="fdbt-wireguard-") as key_directory:
            server_key = Path(key_directory) / "private.key"
            server_key.touch(mode=0o600, exist_ok=False)
            server_key.write_text(server_private + "\n", encoding="ascii")
            self.cmd("gateway", self.wg, "set", self.ingress, "listen-port", "0", "private-key", str(server_key),
                     "peer", client_public, "allowed-ips", ",".join(cidrs))
        self.cmd("gateway", "ip", "link", "set", self.ingress, "mtu", "1280", "up")
        for (version, _, relay, _, ingress), client in zip(self.addresses, cidrs):
            family = f"-{version}"
            flags = ("nodad",) if version == 6 else ()
            self.cmd("gateway", "ip", family, "address", "add", f"{ingress}/{ingress.max_prefixlen}", "dev", self.ingress, *flags)
            self.cmd("gateway", "ip", family, "route", "add", client, "dev", self.ingress)
            # Traffic from the Windows peer never uses the ordinary WAN control routes if the TUN disappears.
            self.cmd("gateway", "ip", family, "route", "add", "unreachable", "default", "metric", "32767", "table", APP_TABLE)
            self.cmd("gateway", "ip", family, "route", "add", "default", "via", str(relay), "dev", self.tunnel,
                     "onlink", "mtu", "1280", "table", APP_TABLE)
            self.cmd("gateway", "ip", family, "rule", "add", "iif", self.ingress, "lookup", APP_TABLE, "priority", "1000")
        port = self.cmd("gateway", self.wg, "show", self.ingress, "listen-port")
        require(int(port) > 0, "WireGuard did not start its private WSL listener")
        return (f"[Interface]\nPrivateKey = {client_private}\nAddress = {', '.join(cidrs)}\nMTU = 1280\n"
                f"DNS = {', '.join(map(str, self.dns))}\n[Peer]\nPublicKey = {public}\n"
                f"AllowedIPs = {', '.join(INTERNET_PREFIXES)}\nEndpoint = {self.guest}:{port}\n")

    def start_windows_peer(self, profile, inventory):
        args = ("-RunInternet", "-Gateway", self.guest, "-StopSignal", windows_path(self.directory) + "\\" + self.stop_file.name,
                "-Heartbeat", windows_path(self.directory) + "\\" + self.heartbeat.name, "-TunnelName", "fdbt" + secrets.token_hex(4),
                "-RelayAddress", self.relay, "-AdapterA", self.paths[0]["adapterId"], "-AdapterB", self.paths[1]["adapterId"],
                "-WslInterface", str(inventory["wslInterface"]))
        self.heartbeat.touch()
        self.start("windows", windows_command(WINDOWS_PEER, *args), stdin=subprocess.PIPE, text=True)
        self.windows_peer = self.children["windows"]
        with self.windows_peer.stdin as incoming:
            incoming.write(profile)
        ready = self.observe("windows", "ready", timeout=40)
        event("connected", routes=ready["destinations"], relay=self.relay)

    def supervise(self):
        previous = None
        while not self.stopping:
            for name, process in self.children.items():
                require(process.poll() is None, f"{name} stopped. See {self.directory / (name + '.log')}")
            paths = self.path_status(self.cmd("gateway", self.glorytun, "path", "dev", self.tunnel))
            self.adjust_path_latency(paths)
            health = {name: (path["state"], path["health"]) for name, path in paths.items()}
            if health != previous:
                self.uplink_event("uplink_state", paths=[{"name": name, **path} for name, path in paths.items()])
                previous = health
            self.heartbeat.touch()
            time.sleep(1)

    def request_stop(self, _number, _frame):
        self.stopping = True

    def close(self):
        self.stop_file.touch()
        errors = []
        for name, process in reversed(list(self.children.items())):
            if process.poll() is None:
                if name not in ("windows", "bridge"):
                    process.terminate()
                try:
                    process.wait(timeout=50 if name == "windows" else 4)
                except subprocess.TimeoutExpired:
                    if name != "windows":
                        process.kill()
                        process.wait()
                    errors.append(f"{name} did not stop within its cleanup window.")
        if self.windows_peer is not None:
            restored = any(event.get("kind") == "cleaned" for event in self.log_events("windows"))
            if not restored or self.windows_peer.returncode != 0:
                errors.append("Windows route restoration could not be verified.")
        for namespace in reversed(self.namespaces):
            if subprocess.run(("ip", "netns", "delete", namespace)).returncode:
                errors.append(f"Could not delete {namespace}.")
        if errors:
            raise RuntimeError(" ".join(errors))


def main():
    parser = argparse.ArgumentParser(description="Run the Windows/WSL two-uplink gateway.")
    parser.add_argument("--config", default=os.environ.get("FDBT_GATEWAY_CONFIG"), type=Path)
    parser.add_argument("--glorytun", required=True)
    parser.add_argument("--wg", default="wg")
    parser.add_argument("--log-dir", default=os.environ.get("FDBT_GATEWAY_LOG_DIR"), type=Path)
    parser.add_argument("--check-installation", action="store_true", help="Inspect tools and adapters without loading a relay configuration.")
    parser.add_argument("--enable-windows-routing", action="store_true", help="Install Internet routes for this session.")
    args = parser.parse_args()
    for tool in (args.glorytun, args.wg, "ip", windows_powershell(), "wslpath"):
        require(shutil.which(tool), f"Missing required executable: {tool}")
    require(hasattr(os, "setns"), "The WSL uplink helper requires Python 3.12 or newer")
    if args.check_installation:
        require(not args.enable_windows_routing, "The installation check cannot enable routing")
        read_wsl_network()
        peer = json.loads(command(*windows_command(WINDOWS_PEER, "-Preflight")))
        adapters = json.loads(command(*windows_command(WINDOWS_BRIDGE, "-ListAdapters", "-AsJson")))
        event("installation", wsl_networking="nat", windows_elevated=peer["elevated"], wireguard_installed=peer["wireguardInstalled"],
              windows_powershell=shutil.which(windows_powershell()),
              adapters=[adapter for adapter in adapters if adapter["Status"] == "Up" and adapter["IPv4"]])
        return
    require(args.config and args.log_dir, "Supply the relay configuration and a session log directory")
    require(os.geteuid() == 0 and os.readlink("/proc/self/ns/mnt") != os.readlink("/proc/1/ns/mnt"),
            "Start the gateway in a private WSL mount namespace as root")
    config = config_from_file(args.config)
    args.log_dir.mkdir(parents=True, exist_ok=True)
    directory = Path(tempfile.mkdtemp(prefix="fdbt-gateway-", dir=args.log_dir.resolve()))
    gateway = Gateway(config, str(Path(shutil.which(args.glorytun)).resolve()), str(Path(shutil.which(args.wg)).resolve()), directory)
    inventory = json.loads(command(*windows_command(WINDOWS_PEER, "-InspectUplinks", "-Gateway", gateway.guest,
                                                    "-RelayAddress", gateway.relay, "-AdapterA", gateway.paths[0]["adapterId"],
                                                    "-AdapterB", gateway.paths[1]["adapterId"])))
    event("windows_network", log_directory=str(directory), **inventory)
    if not args.enable_windows_routing:
        return
    require(inventory["elevated"] and inventory["wireguardInstalled"], "Start routing from an elevated Windows session with WireGuard installed")
    signal.signal(signal.SIGINT, gateway.request_stop)
    signal.signal(signal.SIGTERM, gateway.request_stop)
    try:
        gateway.set_up_namespaces()
        gateway.start_bridge()
        gateway.start_glorytun()
        gateway.start_windows_peer(gateway.start_wireguard(), inventory)
        gateway.supervise()
    finally:
        try:
            gateway.close()
        finally:
            for name in ("uplink-a.json", "uplink-b.json", "bridge.json"):
                (directory / name).unlink(missing_ok=True)


if __name__ == "__main__":
    main()
