import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const shell = process.argv[2] || process.env.FDBT_PWSH || 'pwsh.exe';
const dir = resolve('work', `fdbt-compatible-${Date.now()}`);
mkdirSync(dir, { recursive: true });
const file = randomBytes(2 * 1024 * 1024);
const hash = createHash('sha256').update(file).digest('hex');
const compressed = gzipSync(file);
const origin = createServer((request, response) => {
    const route = request.url;
    if (route === '/redirect') return response.writeHead(302, { Location: '/payload' }).end();
    if (route === '/loop') return response.writeHead(302, { Location: '/loop' }).end();
    if (route === '/missing') return response.writeHead(404).end();
    const full = route === '/compressed' || !request.headers.range;
    const headers = {
        'Content-Disposition': "attachment; filename*=UTF-8''course%20file.zip",
        'Content-Type': 'application/octet-stream'
    };
    if (route !== '/no-tag') headers.ETag = '"test-representation"';
    if (full) {
        if (route === '/compressed') headers['Content-Encoding'] = 'gzip';
        response.writeHead(200, headers);
        const contents = route === '/compressed' ? compressed : file;
        response.write(contents.subarray(0, 64 * 1024));
        return response.end(contents.subarray(64 * 1024));
    }
    const [, low, high] = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range);
    const start = Number(low);
    const end = Number(high);
    headers['Content-Range'] = `bytes ${start}-${end}/${file.length}`;
    headers['Content-Length'] = end - start + 1;
    response.writeHead(206, headers).end(file.subarray(start, end + 1));
});

origin.listen(0, '127.0.0.1');
await once(origin, 'listening');
const url = `http://127.0.0.1:${origin.address().port}`;
async function transfer(label, route, expected = '') {
    const target = join(dir, `${label}.bin`);
    const command = `& ./downloader/fdbt.ps1 -Url '${url}/${route}' -SourceIp @('127.0.0.1','127.0.0.2') ` +
        `-LoopbackFixture -CompatibleDownload -OutputFile '${target.replaceAll("'", "''")}' ` +
        `-Sha256 '${expected}' -ChunkKiB 64 -RequestTimeoutSeconds 5`;
    const process = spawn(shell, ['-NoProfile', '-NonInteractive', '-Command', command], { windowsHide: true });
    process.stdout.resume();
    let error = '';
    process.stderr.on('data', chunk => { error += chunk; });
    const [exit] = await once(process, 'close');
    const events = readFileSync(`${target}.telemetry.jsonl`, 'utf8').trim().split(/\r?\n/).map(JSON.parse);
    return { target, exit, error, events, final: events.at(-1) };
}

try {
    for (const scenario of [
        { label: 'redirect-parallel', route: 'redirect', transport: 'parallel_ranges' },
        { label: 'no-tag-fallback', route: 'no-tag', transport: 'single_stream' },
        { label: 'no-tag-trusted-hash', route: 'no-tag', transport: 'parallel_ranges', expected: hash },
        { label: 'gzip-chunked-fallback', route: 'compressed', transport: 'single_stream', expected: hash }
    ]) {
        const result = await transfer(scenario.label, scenario.route, scenario.expected);
        assert.equal(result.exit, 0, result.error);
        assert.deepEqual(readFileSync(result.target), file);
        assert.equal(result.final.kind, 'run_complete');
        assert.equal(result.final.data.fileName, 'course file.zip');
        assert.equal(result.final.data.sha256, hash);
        assert.equal(result.final.data.hashVerified, Boolean(scenario.expected));
        assert.equal(result.final.data.transport, scenario.transport);
        assert.equal(result.final.data.allSelectedPathsContributed, scenario.transport === 'parallel_ranges');
        if (scenario.transport === 'parallel_ranges') {
            assert.ok(result.events.some(event => event.kind === 'chunk_complete' && event.data.bytes > 64 * 1024));
        }
    }
    for (const [route, error] of [['loop', /redirect/], ['missing', /404/]]) {
        const result = await transfer(route, route);
        assert.notEqual(result.exit, 0);
        assert.match(result.final.data.error, error);
        assert.ok(!existsSync(result.target));
    }
    console.log(`Passed: redirects, adaptive ranges, optional hashes, safe single-link fallback, gzip/chunked responses, file names and failed links. Evidence: ${dir}`);
} finally {
    origin.closeAllConnections();
    origin.close();
}
