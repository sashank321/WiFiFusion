import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, readFile, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('./', import.meta.url));
const outputRoot = fileURLToPath(new URL('../work/fdbt-dashboard/', import.meta.url));
const shell = process.env.FDBT_PWSH || 'pwsh.exe';
const token = randomUUID();
const port = Number(process.argv[2] ?? 4173);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid dashboard port.');
const jobs = new Map();
let activeJob = null;
let connecting = false;
const assets = new Map([
    ['/', ['index.html', 'text/html; charset=utf-8']],
    ['/dashboard.css', ['dashboard.css', 'text/css; charset=utf-8']],
    ['/dashboard.js', ['dashboard.js', 'text/javascript; charset=utf-8']]
]);

function send(response, type, body, status = 200) {
    response.writeHead(status, { 'Content-Type': type });
    response.end(body);
}

function json(response, body, status) {
    send(response, 'application/json; charset=utf-8', JSON.stringify(body), status);
}

class InvalidRequest extends Error {}

function windowsWorker(action, options = {}) {
    return spawn(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
        join(root, 'ui_bridge.ps1'), '-Action', action], { windowsHide: true, ...options });
}

function queryWindows(action, data) {
    return new Promise((resolve, reject) => {
        const child = windowsWorker(action, { timeout: 15000 });
        let stdout = '';
        let stderr = '';
        child.stdin.on('error', reject);
        child.stdin.end(data ? JSON.stringify(data) : undefined);
        child.stdout.setEncoding('utf8').on('data', value => { stdout += value; });
        child.stderr.setEncoding('utf8').on('data', value => { stderr += value; });
        child.on('error', reject);
        child.on('close', code => {
            if (code !== 0) return reject(new Error(stderr.trim() || 'Windows Wi-Fi helper failed. Check PowerShell 7.4 or later.'));
            try { resolve(JSON.parse(stdout)); } catch (error) { reject(error); }
        });
    });
}

let pendingAdapters;
function adapters() {
    pendingAdapters ??= queryWindows('adapters').finally(() => { pendingAdapters = null; });
    return pendingAdapters;
}

async function body(request) {
    if (Number(request.headers['content-length']) > 8192) throw new InvalidRequest('Request is too large.');
    let bytes = 0;
    const chunks = [];
    for await (const chunk of request) {
        bytes += chunk.length;
        if (bytes > 8192) throw new InvalidRequest('Request is too large.');
        chunks.push(chunk);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw new InvalidRequest('Send a valid JSON request.'); }
}

function fixture(job) {
    return new Promise((resolve, reject) => {
        const server = spawn(process.execPath, [join(root, 'fixture.mjs'), '127.0.0.1', '0', '16', '9'], { windowsHide: true });
        job.fixtureServer = server;
        const timeout = setTimeout(() => reject(new Error('The fixture server did not start in time.')), 8000);
        const log = join(job.directory, 'fixture-server.jsonl');
        let firstLine = '';
        let ready = false;
        // Keep the independent origin-side range ledger alongside client telemetry.
        const stream = createWriteStream(log, { flags: 'wx' });
        stream.on('error', reject);
        job.originLogClosed = new Promise(done => stream.once('close', done));
        server.stdout.pipe(stream);
        server.stdout.setEncoding('utf8').on('data', data => {
            if (ready) return;
            firstLine += data;
            const newline = firstLine.indexOf('\n');
            if (newline < 0) return;
            clearTimeout(timeout);
            try {
                const info = JSON.parse(firstLine.slice(0, newline));
                if (info.kind !== 'ready') throw new Error('Unexpected controlled server output.');
                ready = true;
                resolve({ url: `http://127.0.0.1:${info.port}${info.path}`, sha256: info.sha256,
                    sources: ['127.0.0.1', '127.0.0.2'], fixture: true, compatible: true });
            } catch (error) { reject(error); }
        });
        server.stderr.resume();
        server.on('error', error => { clearTimeout(timeout); reject(error); });
        server.on('close', code => { clearTimeout(timeout); if (!ready) reject(new Error(`Fixture exited (${code}).`)); });
    });
}

async function run(job, input) {
    let outcome = 'complete';
    try {
        await mkdir(job.directory, { recursive: true });
        const config = job.mode === 'fixture' ? await fixture(job) : input;
        if (job.state !== 'cancelling') job.state = 'running';
        await new Promise((resolve, reject) => {
            const child = windowsWorker('download');
            job.worker = child;
            let errorText = '';
            child.stdout.resume();
            child.stderr.setEncoding('utf8').on('data', data => { errorText = (errorText + data).slice(-2500); });
            child.stdin.on('error', reject);
            child.stdin.end(JSON.stringify({ ...config, output: job.output, telemetry: job.telemetry, cancelSignal: job.cancelSignal }));
            child.on('error', reject);
            child.on('close', code => {
                if (code === 0) resolve();
                else reject(new Error(errorText.trim() || `Downloader exited (${code}).`));
            });
        });
        const final = await open(job.telemetry, 'r');
        try {
            const { size } = await final.stat();
            const buffer = Buffer.alloc(Math.min(16 * 1024, size));
            const { bytesRead } = await final.read(buffer, 0, buffer.length, size - buffer.length);
            const last = JSON.parse(buffer.subarray(0, bytesRead).toString('utf8').trimEnd().split('\n').at(-1));
            if (last.kind !== 'run_complete') throw new Error('The worker did not record a completed download.');
            job.fileName = last.data.fileName;
        } finally { await final.close(); }
    } catch (error) {
        outcome = job.state === 'cancelling' ? 'cancelled' : 'failed';
        job.error = outcome === 'failed' ? error.message : null;
    } finally {
        job.fixtureServer?.kill();
        await job.originLogClosed;
        job.state = outcome;
        activeJob = null;
    }
}

function attachment(name) {
    const safe = Array.from(String(name).replace(/[\u0000-\u001f\u007f<>:"/\\|?*\u202a-\u202e\u2066-\u2069]/g, '_'))
        .slice(0, 160).join('').replace(/^[. ]+|[. ]+$/g, '') || 'download.bin';
    const encoded = encodeURIComponent(safe).replace(/['()*]/g, value => `%${value.charCodeAt(0).toString(16).toUpperCase()}`);
    return `attachment; filename="${safe.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encoded}`;
}

async function readEvents(job, offset) {
    let file;
    try { file = await open(job.telemetry, 'r'); }
    catch (error) { if (error.code === 'ENOENT') return { events: [], offset: 0, more: false }; throw error; }
    try {
        const size = (await file.stat()).size;
        const cursor = Math.min(offset, size);
        const buffer = Buffer.alloc(Math.min(128 * 1024, size - cursor));
        const { bytesRead } = await file.read(buffer, 0, buffer.length, cursor);
        const end = buffer.subarray(0, bytesRead).lastIndexOf(10) + 1;
        const events = end ? buffer.subarray(0, end).toString('utf8').trim().split('\n').map(JSON.parse) : [];
        return { events, offset: cursor + end, more: bytesRead === buffer.length && cursor + bytesRead < size };
    } finally { await file.close(); }
}

const server = createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'");
    const origin = `http://127.0.0.1:${server.address().port}`;
    if (request.headers.host !== new URL(origin).host) return json(response, { error: 'Use the dashboard address printed in the terminal.' }, 403);
    try {
        const route = new URL(request.url, origin);
        if (request.method === 'GET' && assets.has(route.pathname)) {
            const [filename, type] = assets.get(route.pathname);
            return send(response, type, await readFile(join(root, 'ui', filename)));
        }
        if (request.method === 'GET' && route.pathname === '/api/session') {
            const latest = [...jobs.values()].at(-1);
            return json(response, { token, supportsSavedWifi: true, latest: latest ? { id: latest.id, mode: latest.mode, secondLink: latest.secondLink } : null });
        }
        if (request.method === 'GET' && route.pathname === '/api/adapters') return json(response, await adapters());
        if (request.method === 'GET' && route.pathname === '/api/wifi') return json(response, await queryWindows('wifi'));
        if (request.method === 'POST' && route.pathname === '/api/wifi/connect') {
            if (request.headers.origin !== origin || request.headers['x-fdbt-token'] !== token) {
                return json(response, { error: 'Request did not originate from this dashboard.' }, 403);
            }
            const input = await body(request);
            if (!input || typeof input.id !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(input.id) ||
                typeof input.profile !== 'string' || !input.profile || input.profile.length > 255) {
                return json(response, { error: 'Select an adapter and a saved profile.' }, 400);
            }
            if (activeJob || connecting) return json(response, { error: 'Wait for the current operation to finish.' }, 409);
            connecting = true;
            try { return json(response, await queryWindows('connect', { id: input.id, profile: input.profile }), 202); }
            finally { connecting = false; }
        }
        if (request.method === 'POST' && route.pathname === '/api/run') {
            if (request.headers.origin !== origin || request.headers['x-fdbt-token'] !== token) {
                return json(response, { error: 'Request did not originate from this dashboard.' }, 403);
            }
            if (activeJob || connecting) return json(response, { error: 'Wait for the current operation to finish.' }, 409);
            const input = await body(request);
            if (!input || !['wifi', 'fixture'].includes(input.mode)) return json(response, { error: 'Choose a run mode.' }, 400);
            if (input.mode === 'wifi') {
                let url;
                try { url = new URL(input.url); } catch { return json(response, { error: 'Enter a direct HTTP or HTTPS file URL.' }, 400); }
                input.sha256 ??= '';
                if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
                    typeof input.sha256 !== 'string' || input.sha256 && !/^[a-f\d]{64}$/i.test(input.sha256)) {
                    return json(response, { error: 'Use an HTTP(S) file URL and leave SHA-256 blank or enter a 64-character digest.' }, 400);
                }
                const available = await adapters();
                const expectedLinks = input.baseline === true ? 1 : 2;
                const wiredSecond = expectedLinks === 2 && input.secondLink === 'wired';
                const selected = Array.isArray(input.sources) ? input.sources.map((ip, index) =>
                    available.find(adapter => adapter.IPv4 === ip && adapter.Type === (index === 1 && wiredSecond ? 'Ethernet' : 'Wireless80211'))) : [];
                if (selected.length !== expectedLinks || selected.some(item => !item) ||
                    new Set(selected.map(item => item.Index)).size !== selected.length) {
                    const error = expectedLinks === 1 ? 'Select one active Wi-Fi adapter for the baseline.'
                        : wiredSecond ? 'Select Wi-Fi for Link A and an active USB tether or Ethernet adapter for Link B.'
                            : 'Connect and select two distinct Wi-Fi adapters.';
                    return json(response, { error }, 400);
                }
                input.url = url.href;
                input.fixture = false;
                input.compatible = true;
                input.allowNonWifi = wiredSecond;
            }
            if (activeJob || connecting) return json(response, { error: 'Wait for the current operation to finish.' }, 409);
            const id = randomUUID();
            const directory = join(outputRoot, id);
            const job = { id, directory, mode: input.mode, secondLink: input.allowNonWifi === true && input.mode === 'wifi' ? 'wired' : 'wifi', state: 'starting', error: null,
                output: join(directory, 'download.bin'), telemetry: join(directory, 'telemetry.jsonl'),
                cancelSignal: join(directory, 'cancel.requested') };
            jobs.set(id, job);
            activeJob = job;
            void run(job, input);
            return json(response, { id }, 202);
        }
        const id = /^\/api\/run\/([a-f\d-]+)(?:\/(file|telemetry|origin|cancel))?$/.exec(route.pathname);
        if (request.method === 'POST' && id?.[2] === 'cancel' && jobs.has(id[1])) {
            if (request.headers.origin !== origin || request.headers['x-fdbt-token'] !== token) {
                return json(response, { error: 'Request did not originate from this dashboard.' }, 403);
            }
            const job = jobs.get(id[1]);
            if (job.state === 'cancelling') return json(response, { state: job.state }, 202);
            if (!['starting', 'running'].includes(job.state)) return json(response, { error: 'This download has already ended.' }, 409);
            const previousState = job.state;
            job.state = 'cancelling';
            try {
                await mkdir(job.directory, { recursive: true });
                await writeFile(job.cancelSignal, 'cancel\n');
            } catch (error) {
                if (job.state === 'cancelling') job.state = previousState;
                throw error;
            }
            return json(response, { state: job.state }, 202);
        }
        if (request.method === 'GET' && id && jobs.has(id[1])) {
            const job = jobs.get(id[1]);
            const artifact = id[2];
            if (artifact) {
                if (artifact === 'cancel') return json(response, { error: 'Use POST to cancel.' }, 405);
                if (artifact === 'file' && job.state !== 'complete') return json(response, { error: 'The file is not ready.' }, 409);
                const path = { file: job.output, telemetry: job.telemetry, origin: join(job.directory, 'fixture-server.jsonl') }[artifact];
                let info;
                try { info = await stat(path); } catch (error) { if (error.code === 'ENOENT') return json(response, { error: 'Artifact unavailable.' }, 404); throw error; }
                response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': info.size,
                    'Content-Disposition': attachment({ file: job.fileName || 'download.bin', telemetry: 'telemetry.jsonl', origin: 'fixture-server.jsonl' }[artifact]) });
                if (!info.size) return response.end();
                const stream = createReadStream(path, { end: info.size - 1 });
                stream.on('error', () => response.destroy());
                response.on('close', () => stream.destroy());
                return stream.pipe(response);
            }
            const offset = Number(route.searchParams.get('offset') ?? 0);
            if (!Number.isSafeInteger(offset) || offset < 0) return json(response, { error: 'Invalid telemetry offset.' }, 400);
            const state = job.state;
            return json(response, { state, error: job.error, ...await readEvents(job, offset) });
        }
        json(response, { error: 'Not found.' }, 404);
    } catch (error) {
        json(response, { error: error.message }, error instanceof InvalidRequest ? 400 : 500);
    }
});

server.on('error', error => {
    if (error.code === 'EADDRINUSE') console.error(`Port ${port} is in use. Choose another with -Port.`);
    else console.error(error.message);
    process.exitCode = 1;
});
server.listen(port, '127.0.0.1', () => console.log(`FDBT dashboard: http://127.0.0.1:${server.address().port}`));
process.on('exit', () => {
    activeJob?.worker?.kill();
    activeJob?.fixtureServer?.kill();
});
