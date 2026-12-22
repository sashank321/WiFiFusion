import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const providedBase = process.argv[3];
const server = providedBase ? null : spawn(process.execPath, ['./downloader/dashboard.mjs', '0'], {
    windowsHide: true, env: { ...process.env, FDBT_PWSH: process.argv[2] || process.env.FDBT_PWSH || 'pwsh.exe' }
});
server?.stderr.pipe(process.stderr);
try {
    const base = providedBase ?? (await once(server.stdout, 'data', { signal: AbortSignal.timeout(8000) }))[0]
        .toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    const response = await fetch(base);
    assert.match(await response.text(), /<div id="root"><\/div>/);
    for (const asset of ['dashboard.css', 'dashboard.js']) assert.equal((await fetch(`${base}/${asset}`)).status, 200);
    const { token } = await (await fetch(`${base}/api/session`)).json();
    const adapters = await (await fetch(`${base}/api/adapters`)).json();
    assert.ok(Array.isArray(adapters));
    const wifi = adapters.filter(adapter => adapter.Type === 'Wireless80211');
    const send = headers => fetch(`${base}/api/run`, { method: 'POST', headers,
        body: JSON.stringify({ mode: 'fixture' }) });
    assert.equal((await send({ Origin: 'https://example.test', 'X-FDBT-Token': token })).status, 403);
    const startHeaders = { Origin: base, 'Content-Type': 'application/json', 'X-FDBT-Token': token };
    const invalidJson = await fetch(`${base}/api/run`, { method: 'POST', headers: startHeaders, body: '{invalid' });
    assert.equal(invalidJson.status, 400);
    const wlan = await fetch(`${base}/api/wifi`);
    if (wlan.ok && wifi.length) {
        const devices = await wlan.json();
        assert.ok(devices.some(device => device.State === 'Connected' && device.IPv4.includes(wifi[0].IPv4)));
    } else if (!wlan.ok) {
        console.log(`Native Wi-Fi inventory unavailable: HTTP ${wlan.status}`);
    }
    assert.equal((await fetch(`${base}/api/wifi/connect`, { method: 'POST', headers: startHeaders,
        body: JSON.stringify({ id: 'not-an-adapter-id', profile: 'example' }) })).status, 400);
    const refused = await fetch(`${base}/api/run`, { method: 'POST', headers: startHeaders,
        body: JSON.stringify({ mode: 'wifi', url: `${base}/fixture.bin`, sha256: '0'.repeat(64), sources: [wifi[0]?.IPv4, wifi[0]?.IPv4] }) });
    assert.equal(refused.status, 400);
    assert.match((await refused.json()).error, /two distinct/);
    const ethernet = adapters.find(adapter => adapter.Type === 'Ethernet' && adapter.IPv4 !== wifi[0]?.IPv4);
    if (wifi.length && ethernet) {
        const sendMixed = sources => fetch(`${base}/api/run`, { method: 'POST', headers: startHeaders,
            body: JSON.stringify({ mode: 'wifi', secondLink: 'wired', url: `${base}/missing-test-file`, sources }) });
        assert.equal((await sendMixed([ethernet.IPv4, wifi[0].IPv4])).status, 400);
        const mixed = await sendMixed([wifi[0].IPv4, ethernet.IPv4]);
        assert.equal(mixed.status, 202, await mixed.clone().text());
        const { id } = await mixed.json();
        const route = `${base}/api/run/${id}`;
        let finished = false;
        for (let tries = 0; tries < 90; tries++) {
            const snapshot = await (await fetch(route)).json();
            const start = snapshot.events.find(event => event.kind === 'run_start');
            if (start && snapshot.state === 'running') {
                const cancellation = await fetch(`${route}/cancel`, { method: 'POST', headers: startHeaders });
                assert.ok([202, 409].includes(cancellation.status));
            }
            if (['failed', 'cancelled', 'complete'].includes(snapshot.state)) {
                assert.ok(start, 'Mixed adapter selection must reach the native downloader.');
                assert.deepEqual(start.data.adapters.map(adapter => adapter.Type), ['Wireless80211', 'Ethernet']);
                assert.notEqual(snapshot.state, 'complete', 'The local test route intentionally has no file.');
                finished = true;
                break;
            }
            await delay(150);
        }
        assert.ok(finished, 'Mixed adapter preflight must finish or cancel.');
        console.log('Dashboard accepts separate Wi-Fi and Ethernet adapters and passes both to the Windows downloader.');
    }
    const cancelledResponse = await send(startHeaders);
    assert.equal(cancelledResponse.status, 202);
    const { id: cancelled } = await cancelledResponse.json();
    const cancelledRoute = `${base}/api/run/${cancelled}`;
    let cancellationStarted = false;
    let cancellationEnded = false;
    for (let tries = 0; tries < 80; tries++) {
        const snapshot = await (await fetch(cancelledRoute)).json();
        if (snapshot.state === 'failed' || snapshot.state === 'complete') throw new Error(snapshot.error || 'The cancelled run completed unexpectedly.');
        if (!cancellationStarted && snapshot.events.some(event => event.kind === 'chunk_complete')) {
            const cancel = await fetch(`${cancelledRoute}/cancel`, { method: 'POST', headers: startHeaders });
            assert.equal(cancel.status, 202);
            cancellationStarted = true;
        }
        if (snapshot.state === 'cancelled') {
            assert.ok(snapshot.events.find(event => event.kind === 'run_cancelled')?.data.committedBytes > 0);
            cancellationEnded = true;
            break;
        }
        await delay(125);
    }
    assert.ok(cancellationEnded, 'Cancelled run must reach a terminal state.');
    assert.equal((await fetch(`${cancelledRoute}/file`)).status, 409);
    const cancelledFiles = await readdir(resolve('work', 'fdbt-dashboard', cancelled));
    assert.ok(cancelledFiles.includes('telemetry.jsonl'));
    assert.ok(!cancelledFiles.some(name => name.startsWith('download.bin')));
    assert.equal((await fetch(`${cancelledRoute}/cancel`, { method: 'POST', headers: startHeaders })).status, 409);
    const accepted = await send(startHeaders);
    assert.equal(accepted.status, 202, await accepted.clone().text());
    const { id } = await accepted.json();
    assert.equal((await send(startHeaders)).status, 409);
    assert.equal((await fetch(`${base}/api/run/${id}/file`)).status, 409);
    let state;
    let offset = 0;
    const events = [];
    for (let tries = 0; tries < 70; tries++) {
        const snapshot = await (await fetch(`${base}/api/run/${id}?offset=${offset}`)).json();
        assert.ok(snapshot.offset >= offset);
        offset = snapshot.offset;
        events.push(...snapshot.events);
        state = snapshot.state;
        if (state === 'failed') throw new Error(snapshot.error);
        if (state === 'complete' && !snapshot.more) break;
        await delay(300);
    }
    assert.equal(state, 'complete');
    assert.equal(events.filter(event => event.kind === 'run_complete').length, 1);
    const summary = events.find(event => event.kind === 'run_complete').data;
    assert.equal(summary.bytes, 16 * 1024 ** 2);
    assert.ok(summary.paths.every(path => path.committedBytes > 0));
    assert.ok(events.some(event => event.kind === 'sample'));
    assert.ok(events.some(event => event.kind === 'verification_start'));
    const download = await fetch(`${base}/api/run/${id}/file`);
    assert.match(download.headers.get('content-disposition'), /attachment; filename="fixture\.bin"/);
    assert.equal(createHash('sha256').update(Buffer.from(await download.arrayBuffer())).digest('hex'), summary.sha256);
    const origin = await (await fetch(`${base}/api/run/${id}/origin`)).text();
    const evidence = origin.trim().split('\n').map(JSON.parse);
    assert.equal(evidence[0].kind, 'ready');
    assert.equal(evidence[0].sha256, summary.sha256);
    const servedChunks = evidence.filter(event => event.kind === 'served' && event.finished && event.end > 0);
    const completedChunks = events.filter(event => event.kind === 'chunk_complete');
    assert.equal(servedChunks.length, completedChunks.length);
    assert.equal(servedChunks.reduce((bytes, event) => bytes + event.bytesQueued, 0), summary.bytes);
    assert.equal((await (await fetch(`${base}/api/run/${id}/telemetry`)).text()).trim().split('\n').length, events.length);
    assert.equal((await (await fetch(`${base}/api/session`)).json()).latest.id, id);
    console.log(`Dashboard cancellation, cleanup, restart, Wi-Fi list, live telemetry, verified 16 MiB download and origin evidence passed. Cancelled ${cancelled}. Completed ${id}.`);
} finally {
    server?.kill();
}
