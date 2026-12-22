import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const shell = process.argv[2] || process.env.FDBT_PWSH || 'pwsh.exe';
const dir = resolve('work', `fdbt-checks-${Date.now()}`);
mkdirSync(dir, { recursive: true });
const file = randomBytes(128 * 1024);
const hash = createHash('sha256').update(file).digest('hex');
const attempts = new Map();

const origin = createServer(async (request, response) => {
    if (!request.headers.range) { response.writeHead(405).end(); return; }
    const [, first, last] = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range);
    const start = Number(first);
    const end = Number(last);
    const probe = start === 0 && end === 0;
    const peer = request.socket.remoteAddress;
    if (request.url === '/unreachable-probe' && probe && peer === '127.0.0.2') {
        response.writeHead(503).end();
        return;
    }
    if (!probe && ['/rate-limited', '/returning-link', '/always-down'].includes(request.url)) {
        const key = `${request.url}/${peer}`;
        attempts.set(key, (attempts.get(key) ?? 0) + 1);
        if (request.url === '/rate-limited' && attempts.get(key) === 1) {
            response.writeHead(429, { 'Retry-After': '1' }).end();
            return;
        }
        if (request.url === '/always-down' || (request.url === '/returning-link' && peer === '127.0.0.2' && attempts.get(key) === 1)) {
            response.writeHead(503).end();
            return;
        }
        if (request.url === '/returning-link' && peer === '127.0.0.1') await delay(475);
    }
    if (request.url === '/no-range') {
        response.writeHead(200).end(file);
        return;
    }
    if (request.url === '/bad-with-stalled-peer' && !probe) {
        if (request.socket.remoteAddress === '127.0.0.2') return;
        await delay(150);
    }
    if (request.url === '/recover' && request.socket.remoteAddress === '127.0.0.2' && !probe) {
        response.writeHead(206, {
            'Content-Range': `bytes ${start}-${end}/${file.length}`,
            'Content-Length': end - start + 1, ETag: '"fixture"'
        });
        response.write(file.subarray(start, start + 32 * 1024));
        await delay(350);
        response.destroy();
        return;
    }
    const invalidRange = ['/wrong-range', '/bad-with-stalled-peer'].includes(request.url) && !probe;
    const advertisedStart = invalidRange ? start + 1 : start;
    response.writeHead(206, {
        'Content-Range': `bytes ${advertisedStart}-${end}/${file.length}`,
        'Content-Length': end - start + 1, ETag: '"fixture"'
    });
    if (request.url === '/slow-but-moving' && !probe) {
        for (let offset = start; offset <= end && !response.destroyed; offset += 16 * 1024) {
            response.write(file.subarray(offset, Math.min(end + 1, offset + 16 * 1024)));
            if (offset + 16 * 1024 <= end) await delay(380);
        }
        response.end();
        return;
    }
    response.end(file.subarray(start, end + 1));
});

origin.listen(0, '127.0.0.1');
await once(origin, 'listening');
const url = `http://127.0.0.1:${origin.address().port}`;

async function run(name, digest = hash, dual = true, { timeout = 5, compatible = false } = {}) {
    const target = join(dir, `${name}.bin`);
    const sources = dual ? "@('127.0.0.1','127.0.0.2')" : "@('127.0.0.1')";
    const command = `& ./downloader/fdbt.ps1 -Url '${url}/${name}' -SourceIp ${sources} -LoopbackFixture ` +
        `-OutputFile '${target.replaceAll("'", "''")}' -Sha256 '${digest}' -ChunkKiB 64 -RequestTimeoutSeconds ${timeout}` +
        (compatible ? ' -CompatibleDownload' : '');
    const child = spawn(shell, ['-NoProfile', '-NonInteractive', '-Command', command]);
    let stderr = '';
    child.stdout.resume();
    child.stderr.on('data', chunk => { stderr += chunk; });
    const [exit] = await once(child, 'close');
    const events = readFileSync(`${target}.telemetry.jsonl`, 'utf8').trim().split(/\r?\n/).map(JSON.parse);
    return { exit, target, events, stderr };
}

try {
    const recovered = await run('recover');
    assert.equal(recovered.exit, 0, recovered.stderr);
    assert.deepEqual(readFileSync(recovered.target), file);
    const failure = recovered.events.find(event => event.kind === 'chunk_failure').data;
    assert.equal(failure.Index, -2);
    assert.equal(failure.preservedBytes, 32 * 1024);
    assert.ok(recovered.events.some(event => event.kind === 'chunk_complete' && event.data.Index === -2 && event.data.recoveredPrefix));
    assert.ok(recovered.events.some(event => event.kind === 'chunk_complete' && event.data.Index === -1 && event.data.Start === failure.Start + failure.preservedBytes));
    assert.equal(recovered.events.at(-1).data.paths.reduce((sum, path) => sum + path.receivedBytes, 0), file.length);
    const single = await run('single', hash, false);
    assert.equal(single.exit, 0, single.stderr);
    assert.deepEqual(readFileSync(single.target), file);
    const slow = await run('slow-but-moving', hash, false, { timeout: 1 });
    assert.equal(slow.exit, 0, slow.stderr);
    assert.deepEqual(readFileSync(slow.target), file);
    assert.ok(slow.events.some(event => event.kind === 'chunk_complete' && event.data.durationMs > 1000));
    assert.ok(!slow.events.some(event => event.kind === 'chunk_failure'));
    const limited = await run('rate-limited', hash, false);
    assert.equal(limited.exit, 0, limited.stderr);
    assert.deepEqual(readFileSync(limited.target), file);
    const wait = limited.events.find(event => event.kind === 'origin_backoff');
    const retry = limited.events.find(event => event.kind === 'chunk_start' && event.data.attempt === 2);
    assert.ok(wait && retry && retry.elapsedMs - wait.elapsedMs >= 975);
    const returned = await run('returning-link');
    assert.equal(returned.exit, 0, returned.stderr);
    assert.deepEqual(readFileSync(returned.target), file);
    assert.ok(returned.events.some(event => event.kind === 'path_cooldown' && event.data.Index === -2));
    assert.ok(returned.events.at(-1).data.allSelectedPathsContributed);
    const probe = await run('unreachable-probe', hash, true, { compatible: true });
    assert.equal(probe.exit, 0, probe.stderr);
    assert.deepEqual(readFileSync(probe.target), file);
    assert.equal(probe.events.at(-1).data.transport, 'single_range');
    const down = await run('always-down', hash, false);
    assert.notEqual(down.exit, 0);
    assert.equal(down.events.filter(event => event.kind === 'chunk_start').length, 3);
    assert.ok(down.events.some(event => event.kind === 'path_retired'));
    assert.equal(existsSync(down.target), false);
    const stalled = await run('bad-with-stalled-peer');
    assert.notEqual(stalled.exit, 0);
    assert.match(stalled.events.at(-1).data.error, /Content-Range/);
    assert.ok(stalled.events.some(event => event.kind === 'chunk_start' && event.data.Index === -2));
    assert.ok(!stalled.events.some(event => event.kind === 'chunk_failure' && event.data.Index === -2));
    assert.equal(existsSync(stalled.target), false);
    for (const [name, digest, error] of [
        ['wrong-range', hash, /Content-Range/], ['no-range', hash, /HTTP 206/], ['wrong-hash', '0'.repeat(64), /SHA-256 mismatch/]
    ]) {
        const failed = await run(name, digest);
        assert.notEqual(failed.exit, 0);
        assert.match(failed.events.at(-1).data.error, error);
        assert.equal(existsSync(failed.target), false);
    }
    assert.equal(readdirSync(dir).some(name => name.includes('.part-')), false);
    console.log(`Passed: suffix-only recovery (32 KiB retained), active slow range with 1 s idle timeout, Retry-After, returning interface, offline probe, bounded retries, cancellation and integrity. Evidence: ${dir}`);
} finally {
    origin.closeAllConnections();
    origin.close();
}
