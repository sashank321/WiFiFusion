import argparse
import json
import shutil
import socket
import ssl
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


class Origin(ThreadingHTTPServer):
    address_family = socket.AF_INET6


class Download(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_GET(self):
        if not self.path.startswith("/file/") or "Range" in self.headers:
            self.send_error(400)
            return
        self.send_response(200)
        self.send_header("Content-Length", str(self.server.payload.stat().st_size))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True
        with self.server.payload.open("rb") as source:
            shutil.copyfileobj(source, self.wfile, length=64 * 1024)

    def log_request(self, code="-", size="-"):
        print(json.dumps({"path": self.path, "status": code, "peer": self.client_address[0]}), flush=True)


def echo_datagrams(sock):
    with sock:
        while True:
            data, peer = sock.recvfrom(4096)
            sock.sendto(data, peer)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(args.directory / "origin.crt", args.directory / "origin.key")
    udp = socket.socket(socket.AF_INET6, socket.SOCK_DGRAM)
    udp.bind(("::", 8444))
    threading.Thread(target=echo_datagrams, args=(udp,), daemon=True).start()
    with Origin(("::", 8443), Download) as server:
        server.payload = args.directory / "fixture.bin"
        server.socket = context.wrap_socket(server.socket, server_side=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
