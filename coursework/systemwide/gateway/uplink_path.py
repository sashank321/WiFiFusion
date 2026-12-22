import argparse
import hmac
import ipaddress
import json
import os
import selectors
import signal
import socket
import sys
import time
from pathlib import Path


MAX_DATAGRAM = 65_507
REGISTRATION_TIMEOUT = 5


def endpoint(value, *, listen=False):
    address, port = value.rsplit(":", 1)
    address = ipaddress.IPv4Address(address)
    port = int(port)
    if address.is_unspecified or address.is_multicast or not (0 if listen else 1) <= port <= 65_535:
        raise ValueError(f"Invalid IPv4 endpoint {value}")
    return str(address), port


def open_gateway(listen, peer, namespace):
    if namespace is None:
        return open_socket(listen, peer)
    if Path(namespace).name != namespace or namespace in (".", ".."):
        raise ValueError("Supply the name of a network namespace under /run/netns")
    with open("/proc/self/ns/net", "rb") as original, (Path("/run/netns") / namespace).open("rb") as target:
        os.setns(target.fileno(), os.CLONE_NEWNET)
        try:
            return open_socket(listen, peer)
        finally:
            os.setns(original.fileno(), os.CLONE_NEWNET)


def open_socket(listen, peer=None):
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 1_048_576)
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, 1_048_576)
        sock.bind(listen)
        if peer is not None:
            sock.connect(peer)
        sock.setblocking(False)
        return sock
    except BaseException:
        sock.close()
        raise


def event(kind, **data):
    print(json.dumps({"kind": kind, **data}), flush=True)


def forward(windows, gateway, windows_address, token, stop_on_eof):
    windows_peer = None
    registered_at = 0
    with selectors.DefaultSelector() as selector:
        selector.register(windows, selectors.EVENT_READ)
        selector.register(gateway, selectors.EVENT_READ)
        if stop_on_eof:
            selector.register(sys.stdin, selectors.EVENT_READ)
        event("ready", windows=windows.getsockname(), gateway=gateway.getsockname())
        while True:
            for key, _ in selector.select():
                if key.fileobj == sys.stdin:
                    if not sys.stdin.readline():
                        return
                    continue
                now = time.monotonic()
                if key.fileobj == windows:
                    data, peer = windows.recvfrom(MAX_DATAGRAM)
                    if peer[0] != windows_address:
                        continue
                    if hmac.compare_digest(data, token):
                        if peer != windows_peer:
                            event("registered", peer=peer)
                        windows_peer = peer
                        registered_at = now
                    elif peer == windows_peer and now - registered_at < REGISTRATION_TIMEOUT:
                        send(gateway, data)
                else:
                    try:
                        data = gateway.recv(MAX_DATAGRAM)
                    except (BlockingIOError, ConnectionRefusedError):
                        continue
                    if windows_peer is not None and now - registered_at < REGISTRATION_TIMEOUT:
                        send(windows, data, windows_peer)


def send(sock, data, peer=None):
    try:
        if peer is None:
            sock.send(data)
        else:
            sock.sendto(data, peer)
    except (BlockingIOError, ConnectionRefusedError):
        # Both sides run a datagram transport with their own loss detection.
        pass


def interrupt(_signum, _frame):
    raise KeyboardInterrupt


def main():
    parser = argparse.ArgumentParser(description="Forward one WSL gateway uplink through Windows Winsock.")
    parser.add_argument("--config", required=True, type=Path)
    parser.add_argument("--stop-on-eof", action="store_true")
    args = parser.parse_args()
    config = json.loads(args.config.read_text(encoding="utf-8"))
    token = bytes.fromhex(config["token"])
    if len(token) != 32:
        raise ValueError("Expected a 32-byte registration token")
    signal.signal(signal.SIGTERM, interrupt)
    with open_socket(endpoint(config["windowsListen"], listen=True)) as windows, open_gateway(
        endpoint(config["gatewayListen"], listen=True), endpoint(config["gatewayPeer"]), config.get("namespace")
    ) as gateway:
        try:
            forward(windows, gateway, str(ipaddress.IPv4Address(config["windowsAddress"])), token, args.stop_on_eof)
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
