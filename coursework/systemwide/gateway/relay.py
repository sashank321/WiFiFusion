import argparse
import ipaddress
import json
import os
import re
import shutil
import signal
import subprocess
import time
from pathlib import Path


BLOCKED_V4 = ("0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12",
              "192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24", "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24",
              "203.0.113.0/24", "224.0.0.0/3")
BLOCKED_V6 = ("2001::/23", "2001:db8::/32", "2002::/16", "3fff::/20")


def command(*args, source=None):
    return subprocess.run(args, check=True, input=source, text=True, stdout=subprocess.PIPE).stdout.strip()


def require(condition, message):
    if not condition:
        raise ValueError(message)


def interface_name(value):
    require(re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,14}", value), "Invalid Linux interface name")
    return value


def event(kind, **fields):
    print(json.dumps({"kind": kind, **fields}), flush=True)


class Relay:
    def __init__(self, config, glorytun, nft):
        self.glorytun = glorytun
        self.nft = nft
        self.device = interface_name(config["tunnelInterface"])
        self.egress = interface_name(config["egressInterface"])
        require(self.device != self.egress, "The WAN and tunnel interfaces must be separate")
        # Keep resource ownership exclusive, even when two similarly named interfaces share the host.
        self.table = "fdbt_" + self.device.encode("ascii").hex()
        self.listen = ipaddress.IPv4Address(config["listenAddress"])
        self.port = config["listenPort"]
        require(type(self.port) is int and 1 <= self.port <= 65535, "Invalid tunnel UDP port")
        require(not (self.listen.is_unspecified or self.listen.is_multicast or self.listen.is_loopback),
                "Use the specific IPv4 address reached by the two WAN paths")
        self.key = Path(config["keyFile"]).resolve()
        self.networks = []
        for version in (4, 6):
            tunnel = ipaddress.ip_interface(config[f"tunnelIPv{version}"])
            gateway = ipaddress.ip_address(config[f"gatewayIPv{version}"])
            client = ipaddress.ip_address(config[f"clientIPv{version}"])
            allowed = config.get(f"egressIPv{version}Cidr")
            destination = ipaddress.ip_network(allowed) if allowed else None
            require(tunnel.version == gateway.version == client.version == version, "Mixed tunnel address families")
            require(gateway in tunnel.network and gateway != tunnel.ip and client not in tunnel.network,
                    "Use a gateway address on the tunnel subnet and a client address outside that subnet")
            require(not any(address.is_unspecified or address.is_multicast or address.is_loopback or address.is_link_local
                            for address in (tunnel.ip, gateway, client)), "Invalid tunnel or client address")
            require(destination is None or (destination.version == version and destination.prefixlen > 0),
                    "A destination restriction must be a non-default subnet of the matching address family")
            self.networks.append((version, tunnel, gateway, client, destination))
        self.process = None
        self.installed = False
        self.stopping = False

    def check(self):
        require(os.geteuid() == 0, "Run the relay as root on the Linux relay host")
        require(self.key.is_file() and self.key.stat().st_mode & 0o077 == 0, "Protect the relay key file with mode 0600")
        require(re.fullmatch(rb"[0-9a-fA-F]{64}\s*", self.key.read_bytes()), "Expected a Glorytun key file")
        addresses = json.loads(command("ip", "-j", "-4", "addr", "show"))
        require(any(address.get("local") == str(self.listen) for item in addresses for address in item["addr_info"]),
                "The relay listen address is not assigned to this host")
        links = json.loads(command("ip", "-j", "link", "show"))
        require(not any(link["ifname"] == self.device for link in links), "The relay tunnel interface already exists")
        require(any(link["ifname"] == self.egress and "UP" in link["flags"] for link in links), "The egress is not available")
        for name in ("ipv4/ip_forward", "ipv6/conf/all/forwarding"):
            require(Path("/proc/sys/net", name).read_text().strip() == "1", f"The relay host must enable {name}")
        for version, _, _, _, destination in self.networks:
            if destination is not None:
                target = destination.network_address if destination.num_addresses <= 2 else destination.network_address + 1
            else:
                target = "1.1.1.1" if version == 4 else "2606:4700:4700::1111"
            route = json.loads(command("ip", "-j", f"-{version}", "route", "get", str(target)))[0]
            require(route.get("dev") == self.egress and route.get("type") not in ("local", "blackhole", "unreachable"),
                    f"The configured interface is not the IPv{version} egress")

    def install_rules(self):
        device = json.dumps(self.device)
        egress = json.dumps(self.egress)
        counters = ("from_client4", "from_client6", "to_client4", "to_client6", "blocked_forward", "blocked_local")
        rules = [f"create table inet {self.table}"]
        rules += [f"add counter inet {self.table} {name}" for name in counters]
        for chain, hook in (("input", "filter hook input priority filter"), ("forward", "filter hook forward priority filter"),
                            ("source_nat", "nat hook postrouting priority srcnat")):
            rules.append(f"add chain inet {self.table} {chain} {{ type {hook}; policy accept; }}")
        table = f"inet {self.table}"
        rules.append(f"add rule {table} input iifname {device} counter name blocked_local drop")
        for version, _, _, client, allowed in self.networks:
            family = "ip" if version == 4 else "ip6"
            if allowed is not None:
                destination = f"{family} daddr {allowed}"
            elif version == 4:
                destination = f"ip daddr != {{ {', '.join(BLOCKED_V4)} }}"
            else:
                destination = f"ip6 daddr 2000::/3 ip6 daddr != {{ {', '.join(BLOCKED_V6)} }}"
            match = f"iifname {device} oifname {egress} {family} saddr {client} {destination}"
            rules.append(f"add rule {table} forward {match} ct state {{ new, established, related }} counter name from_client{version} accept")
            rules.append(f"add rule {table} forward iifname {egress} oifname {device} {family} daddr {client} "
                         f"ct state {{ established, related }} counter name to_client{version} accept")
            rules.append(f"add rule {table} source_nat iifname {device} oifname {egress} {family} saddr {client} masquerade")
        rules.append(f"add rule {table} forward iifname {device} counter name blocked_forward drop")
        rules.append(f"add rule {table} forward oifname {device} counter name blocked_forward drop")
        command(self.nft, "-f", "-", source="\n".join(rules) + "\n")
        self.installed = True

    def start(self):
        self.check()
        self.install_rules()
        self.process = subprocess.Popen((self.glorytun, "bind", str(self.listen), str(self.port), "dev", self.device,
                                         "keyfile", str(self.key)))
        deadline = time.monotonic() + 10
        while subprocess.run(("ip", "link", "show", "dev", self.device), stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL).returncode != 0:
            if self.process.poll() is not None or time.monotonic() >= deadline:
                raise RuntimeError("Glorytun failed to start its relay device")
            time.sleep(0.1)
        command("ip", "link", "set", self.device, "mtu", "1280", "up")
        for version, tunnel, gateway, client, _ in self.networks:
            flags = ("nodad",) if version == 6 else ()
            command("ip", f"-{version}", "address", "add", str(tunnel), "dev", self.device,
                    *flags)
            route_length = 32 if version == 4 else 128
            command("ip", f"-{version}", "route", "add", f"{client}/{route_length}", "via", str(gateway),
                    "dev", self.device, "mtu", "1280")
        command(self.glorytun, "set", "dev", self.device, "keepalive", "250ms")
        event("ready", interface=self.device, egress=self.egress, firewall_table=self.table,
              listener=f"{self.listen}:{self.port}")

    def request_stop(self, _signal, _frame):
        self.stopping = True

    def wait(self):
        while not self.stopping:
            result = self.process.poll()
            if result is not None:
                raise RuntimeError(f"Glorytun exited before relay shutdown ({result})")
            time.sleep(0.2)

    def close(self):
        try:
            if self.process and self.process.poll() is None:
                self.process.terminate()
                try:
                    self.process.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    self.process.kill()
                    self.process.wait()
        finally:
            if self.installed:
                try:
                    result = json.loads(command(self.nft, "-j", "list", "counters", "table", "inet", self.table))
                    event("counters", values={item["counter"]["name"]: {"packets": item["counter"]["packets"],
                                                                       "bytes": item["counter"]["bytes"]}
                                              for item in result["nftables"] if "counter" in item})
                finally:
                    command(self.nft, "delete", "table", "inet", self.table)


def main():
    parser = argparse.ArgumentParser(description="Run a scoped dual-stack Glorytun relay and NAT.")
    parser.add_argument("--config", type=Path, required=True)
    parser.add_argument("--glorytun", required=True)
    parser.add_argument("--nft", default="nft")
    args = parser.parse_args()
    for tool in (args.glorytun, args.nft, "ip"):
        require(shutil.which(tool), f"Missing required executable: {tool}")
    config = json.loads(args.config.read_text(encoding="utf-8"))
    relay = Relay(config, args.glorytun, args.nft)
    signal.signal(signal.SIGINT, relay.request_stop)
    signal.signal(signal.SIGTERM, relay.request_stop)
    try:
        relay.start()
        relay.wait()
    finally:
        relay.close()


if __name__ == "__main__":
    main()
