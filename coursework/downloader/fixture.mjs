import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

const [host = '127.0.0.1', portText = '8080', mibText = '16', delayText = '4'] = process.argv.slice(2);
const [port, mib, delayMs] = [portText, mibText, delayText].map(Number);
if (!Number.isInteger(port) || port < 0 || port > 65535 || !Number.isInteger(mib) || mib < 1 || mib > 256 ||
    !Number.isInteger(delayMs) || delayMs < 0 || delayMs > 1000) {
    throw new Error('Usage: node downloader/fixture.mjs [listen host] [port] [file MiB, 1–256] [delay ms per 32 KiB]');
}

const file = Buffer.alloc(mib * 1024 * 1024);
let state = 0x24516371;
for (let offset = 0; offset < file.length; offset += 4) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    file.writeUInt32LE(state >>> 0, offset);
}
const sha256 = createHash('sha256').update(file).digest('hex');
const etag = `"sha256-${sha256}"`;

const server = createServer(async (request, response) => {
    if (request.url !== '/fixture.bin' || request.method !== 'GET') {
        response.writeHead(404).end();
        return;
    }
    if (request.headers['if-match'] && request.headers['if-match'] !== etag) {
        response.writeHead(412).end();
        return;
    }
    const match = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? '');
    const start = match ? Number(match[1]) : 0;
    const end = match ? Number(match[2]) : file.length - 1;
    if (start > end || end >= file.length || (request.headers.range && !match)) {
        response.writeHead(416, { 'Content-Range': `bytes */${file.length}` }).end();
        return;
    }

    let bytesQueued = 0;
    let finished = false;
    const startedAt = new Date().toISOString();
    const source = request.socket.remoteAddress;
    const sourcePort = request.socket.remotePort;
    response.once('finish', () => { finished = true; });
    response.once('close', () => {
        console.log(JSON.stringify({ kind: 'served', startedAt, endedAt: new Date().toISOString(),
            source, sourcePort, start, end, bytesQueued, finished }));
    });
    response.writeHead(match ? 206 : 200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': end - start + 1,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
        ETag: etag,
        ...(match ? { 'Content-Range': `bytes ${start}-${end}/${file.length}` } : {})
    });
    try {
        for (let pos = start; pos <= end && !response.destroyed; pos += 32768) {
            const part = file.subarray(pos, Math.min(pos + 32768, end + 1));
            bytesQueued += part.length;
            if (!response.write(part)) await once(response, 'drain', { signal: drainSignal(response) });
            if (delayMs && pos + part.length <= end) await delay(delayMs);
        }
        if (!response.destroyed) response.end();
    } catch (error) {
        if (!response.destroyed) response.destroy(error);
    }
});

function drainSignal(response) {
    // One signal per response prevents abandoned backpressure waits on a dropped connection.
    let signal = disconnectSignals.get(response);
    if (!signal) {
        const controller = new AbortController();
        response.once('close', () => controller.abort());
        signal = controller.signal;
        disconnectSignals.set(response, signal);
    }
    return signal;
}

const disconnectSignals = new WeakMap();
server.listen(port, host, () => {
    console.log(JSON.stringify({ kind: 'ready', host, port: server.address().port, path: '/fixture.bin', bytes: file.length, sha256, delayMs }));
});
