import json
import selectors
import socket
import sys


def main():
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock, selectors.DefaultSelector() as selector:
        sock.bind((sys.argv[1], 0))
        selector.register(sock, selectors.EVENT_READ)
        selector.register(sys.stdin, selectors.EVENT_READ)
        print(json.dumps({"address": sock.getsockname()[0], "port": sock.getsockname()[1]}), flush=True)
        manual = len(sys.argv) > 2 and sys.argv[2] == "manual"
        echo = not manual
        while True:
            for key, _ in selector.select():
                if key.fileobj == sock:
                    data, peer = sock.recvfrom(65_507)
                    event = {"bytes": len(data), "source": peer[0], "sourcePort": peer[1]}
                    if manual:
                        event["data"] = data.hex()
                    print(json.dumps(event), flush=True)
                    if echo:
                        sock.sendto(data, peer)
                else:
                    command = sys.stdin.readline().strip()
                    if not command or command == "stop":
                        return
                    if manual and command.startswith("send "):
                        _, port, data = command.split()
                        sock.sendto(bytes.fromhex(data), (sock.getsockname()[0], int(port)))
                        continue
                    echo = command == "resume"
                    print(json.dumps({"state": command}), flush=True)


if __name__ == "__main__":
    main()
