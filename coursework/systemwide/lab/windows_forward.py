import argparse
import asyncio
import contextlib
import selectors
import socket

from systemwide.gateway.uplink_path import MAX_DATAGRAM, endpoint, event, open_gateway, open_socket, send


def relay_path(args):
    with open_socket(endpoint(args.windows_listen, listen=True)) as windows, open_gateway(
        endpoint(args.relay_listen), endpoint(args.relay_peer), args.namespace
    ) as relay, selectors.DefaultSelector() as selector:
        selector.register(windows, selectors.EVENT_READ)
        selector.register(relay, selectors.EVENT_READ)
        event("ready", listen=windows.getsockname())
        peer = None
        while True:
            for key, _ in selector.select():
                if key.fileobj is windows:
                    data, sender = windows.recvfrom(MAX_DATAGRAM)
                    if sender[0] != args.windows_address or (peer is not None and sender != peer):
                        continue
                    if peer is None:
                        peer = sender
                        event("windows_peer", peer=peer)
                    send(relay, data)
                else:
                    try:
                        data = relay.recv(MAX_DATAGRAM)
                    except (BlockingIOError, ConnectionRefusedError):
                        continue
                    if peer is not None:
                        send(windows, data, peer)


async def copy(reader, writer):
    while data := await reader.read(64 * 1024):
        writer.write(data)
        await writer.drain()
    writer.write_eof()


async def tcp_ingress(args):
    async def connected(reader, writer):
        outbound = None
        try:
            if writer.get_extra_info("peername")[0] != args.windows_address:
                return
            inbound, outbound = await asyncio.wait_for(asyncio.open_connection(args.origin, 8443), timeout=6)
            async with asyncio.TaskGroup() as group:
                group.create_task(copy(reader, outbound))
                group.create_task(copy(inbound, writer))
        except* (OSError, TimeoutError):
            pass
        finally:
            for stream in (writer, outbound):
                if stream is not None:
                    stream.close()
                    with contextlib.suppress(OSError):
                        await stream.wait_closed()

    # The host opens the private listener. Origin sockets created here inherit the lab client namespace.
    with socket.socket(fileno=args.listen_fd) as listener:
        async with await asyncio.start_server(connected, sock=listener) as server:
            event("ready", listen=listener.getsockname())
            await server.serve_forever()


def main():
    parser = argparse.ArgumentParser(description="Internal forwarding processes for the Windows bonding lab.")
    subcommands = parser.add_subparsers(dest="mode", required=True)
    relay = subcommands.add_parser("relay")
    relay.add_argument("--windows-listen", required=True)
    relay.add_argument("--windows-address", required=True)
    relay.add_argument("--relay-listen", required=True)
    relay.add_argument("--relay-peer", required=True)
    relay.add_argument("--namespace", required=True)
    tcp = subcommands.add_parser("tcp")
    tcp.add_argument("--listen-fd", type=int, required=True)
    tcp.add_argument("--origin", required=True)
    tcp.add_argument("--windows-address", required=True)
    args = parser.parse_args()
    if args.mode == "relay":
        relay_path(args)
    else:
        asyncio.run(tcp_ingress(args))


if __name__ == "__main__":
    main()
