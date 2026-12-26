"""Time one download over link A alone, link B alone, and both links together.

Usage: python tools/two-link-test.py <link A local IPv4> <link B local IPv4>
       python tools/two-link-test.py <Wi-Fi local IPv4> socks5://<phone IPv4>:1080
The second form needs one adapter: link B goes over the same Wi-Fi to a proxy on the phone,
which sends it out over mobile data. The phone also does the name lookup.
Link B is treated as metered: the run never requests more than --cap-mb through it.
Every link uses the same number of streams, and all results are checked for identical bytes.
"""
import argparse
import getpass
import hashlib
import http.client
import socket
import ssl
import statistics
import threading
import time
from urllib.parse import urlparse

HOST = 'dl.google.com'
PATH = '/android/repository/android-ndk-r27c-windows.zip'
CHUNK = 1 << 20

parser = argparse.ArgumentParser()
parser.add_argument('link_a')
parser.add_argument('link_b')
parser.add_argument('--mb', type=int, default=24)
parser.add_argument('--rounds', type=int, default=3)
parser.add_argument('--streams', type=int, default=4)
parser.add_argument('--cap-mb', type=int, default=95)
parser.add_argument('--b-alone', type=int, default=12, help='MB for a run over link B only; 0 skips it')
parser.add_argument('--pause', type=int, default=0, help='seconds to wait between runs')
parser.add_argument('--login', action='store_true', help='ask for the proxy username and password')
args = parser.parse_args()
login = (input('Proxy username: ').encode(), getpass.getpass('Proxy password (hidden as you type): ').encode()) if args.login else None
metered = 0
lock = threading.Lock()


def read_exact(sock, count):
    data = b''
    while len(data) < count:
        piece = sock.recv(count - len(data))
        if not piece:
            raise ConnectionError('Proxy closed the connection')
        data += piece
    return data


class ProxiedConnection(http.client.HTTPSConnection):
    """HTTPS through a SOCKS5 proxy, with a password when --login is given."""

    def __init__(self, host, proxy, source, timeout=20):
        super().__init__(host, timeout=timeout)
        self.proxy, self.source = proxy, source

    def connect(self):
        sock = socket.create_connection((self.proxy.hostname, self.proxy.port), self.timeout, (self.source, 0))
        try:
            method = 2 if login else 0
            sock.sendall(bytes([5, 1, method]))
            if read_exact(sock, 2) != bytes([5, method]):
                raise ConnectionError('Proxy refused this login type (is a password set on the phone?)')
            if login:
                user, password = login
                sock.sendall(bytes([1, len(user)]) + user + bytes([len(password)]) + password)
                if read_exact(sock, 2)[1]:
                    raise ConnectionError('Wrong proxy username or password')
            name = self.host.encode()
            sock.sendall(b'\x05\x01\x00\x03' + bytes([len(name)]) + name + self.port.to_bytes(2, 'big'))
            reply = read_exact(sock, 4)
            if reply[1]:
                raise ConnectionError(f'Proxy could not connect (code {reply[1]})')
            size = {1: 4, 4: 16}.get(reply[3]) or read_exact(sock, 1)[0]
            read_exact(sock, size + 2)
            self.sock = ssl.create_default_context().wrap_socket(sock, server_hostname=self.host)
        except BaseException:
            sock.close()
            raise


def open_link(link, host=HOST):
    if link.startswith('socks5://'):
        return ProxiedConnection(host, urlparse(link), args.link_a)
    return http.client.HTTPSConnection(host, timeout=20, source_address=(link, 0))


def public_address(link):
    connection = open_link(link, 'api.ipify.org')
    try:
        connection.request('GET', '/')
        return connection.getresponse().read()
    finally:
        connection.close()


def fetch(connection, index):
    start = index * CHUNK
    connection.request('GET', PATH, headers={'Range': f'bytes={start}-{start + CHUNK - 1}'})
    response = connection.getresponse()
    body = response.read()
    if response.status != 206 or len(body) != CHUNK:
        raise RuntimeError(f'HTTP {response.status}, {len(body)} bytes')
    return body


def run(links, megabytes):
    """Download the first `megabytes` MiB; idle streams take the next piece, so faster links do more."""
    global metered
    todo = list(range(megabytes))[::-1]
    parts, moved, errors = {}, {link: 0 for link in links}, []
    failures = {link: 0 for link in links}

    def worker(link):
        global metered
        connection = None
        while True:
            with lock:
                if not todo:
                    break
                if link == args.link_b:
                    if metered + 1 > args.cap_mb:
                        break
                    metered += 1
                index = todo.pop()
            try:
                if connection is None:
                    connection = open_link(link)
                body = fetch(connection, index)
                with lock:
                    parts[index] = body
                    moved[link] += 1
            except Exception as error:
                with lock:
                    todo.append(index)
                    errors.append(f'{type(error).__name__}: {error}')
                    failures[link] += 1
                if connection:
                    connection.close()
                connection = None
                if failures[link] > 16:
                    break  # Give up on this link; the other one finishes the file.
                time.sleep(0.5)
        if connection:
            connection.close()

    began = time.perf_counter()
    threads = [threading.Thread(target=worker, args=(link,)) for link in links for _ in range(args.streams)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    seconds = time.perf_counter() - began
    if len(parts) != megabytes:
        raise SystemExit(f'Incomplete download ({len(parts)}/{megabytes} MB). Last error: {errors[-1:]}')
    digest = hashlib.sha256(b''.join(parts[i] for i in range(megabytes))).hexdigest()
    return megabytes * CHUNK * 8 / 1e6 / seconds, moved, digest, len(errors)


different_exit = False
if public_address(args.link_a) == public_address(args.link_b):
    print('WARNING: both links reach the internet from the same address, so link B may not be using mobile data.', flush=True)
else:
    print('Links use different internet connections: yes', flush=True)
    different_exit = True

speeds = {'A alone': [], 'Both': []}
digests = set()
if args.b_alone:
    speed, _, _, retries = run([args.link_b], args.b_alone)
    print(f'B alone ({args.b_alone} MB): {speed:.1f} Mbps, retries {retries}', flush=True)
for number in range(1, args.rounds + 1):
    order = [('A alone', [args.link_a]), ('Both', [args.link_a, args.link_b])]
    for name, links in order if number % 2 else order[::-1]:
        time.sleep(args.pause)
        speed, moved, digest, retries = run(links, args.mb)
        speeds[name].append(speed)
        digests.add(digest)
        print(f'round {number} {name}: {speed:.1f} Mbps, MB per link {list(moved.values())}, retries {retries}', flush=True)
a, both = statistics.median(speeds['A alone']), statistics.median(speeds['Both'])
print(f'median A alone {a:.1f}, both {both:.1f}, change {100 * (both / a - 1):+.0f}%')
wins = sum(b > w for w, b in zip(speeds['A alone'], speeds['Both']))
passed = different_exit and len(digests) == 1 and both >= 1.15 * a and wins >= 0.8 * args.rounds
print(f'both faster in {wins} of {args.rounds} pairs')
print('RESULT:', 'PASS' if passed else 'NOT PASSED', '(needs 15% faster, 4 of 5 pairs, a different connection, identical files)')
print(f'files identical: {len(digests) == 1}; metered data requested: {metered} MB')
