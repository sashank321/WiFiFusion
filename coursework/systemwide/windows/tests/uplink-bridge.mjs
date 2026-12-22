import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import dgram from 'node:dgram';
import { once } from 'node:events';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { resolve, join, relative } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';

const shell = process.argv[2] ?? 'pwsh.exe';
const distro = process.argv[3] ?? 'Ubuntu';
const script = resolve('systemwide/windows/uplink_bridge.ps1');
const loopback = '127.0.0.1';
const work = resolve('work/systemwide-lab');
const sockets = [];

function observed(program, args) {
    const child = spawn(program, args, { windowsHide: true });
    const lines = [];
    let stderr = '';
    let failure;
    child.on('error', error => { failure = error; });
    child.stdin.on('error', error => { failure ??= error; });
    child.stderr.on('data', data => { stderr += data; });
    createInterface({ input: child.stdout }).on('line', line => {
        try { lines.push(JSON.parse(line)); }
        catch { stderr += `${line}\n`; }
    });
    const closed = new Promise(done => child.once('close', (code, signal) => done({ code, signal, stderr, failure })));
    return { child, lines, closed };
}

async function waitFor(process, predicate, description, timeout = 12_000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
        const event = process.lines.find(predicate);
        if (event) return event;
        if (process.child.exitCode !== null || process.child.signalCode !== null) {
            const result = await process.closed;
            throw new Error(`${description}: ${result.stderr || result.code}`);
        }
        await delay(25);
    }
    throw new Error(`Timed out waiting for ${description}: ${JSON.stringify(process.lines)}`);
}

async function bind(address = loopback, port = 0) {
    const socket = dgram.createSocket('udp4');
    socket.bind(port, address);
    await once(socket, 'listening');
    sockets.push(socket);
    return socket;
}

async function freePort(address = loopback) {
    const socket = await bind(address);
    const port = socket.address().port;
    socket.close();
    return port;
}

async function expectEcho(socket, port, payload, timeout = 2000) {
    const timer = AbortSignal.timeout(timeout);
    const pending = once(socket, 'message', { signal: timer });
    socket.send(payload, port, loopback);
    const [received, peer] = await pending;
    assert.deepEqual(received, payload);
    assert.equal(peer.port, port);
    assert.equal(peer.address, loopback);
}

const adapters = JSON.parse(execFileSync(shell, ['-NoProfile', '-NonInteractive', '-Command',
    '& ./systemwide/windows/uplink_bridge.ps1 -ListAdapters | Where-Object Status -eq Up | ConvertTo-Json -Depth 4 -Compress'],
{ encoding: 'utf8', windowsHide: true }));
const windowsLoopback = adapters.find(adapter => adapter.IPv4.includes(loopback));
const guestRoutes = JSON.parse(execFileSync('wsl.exe', ['-d', distro, '--', 'ip', '-j', '-4', 'route', 'show', 'default'],
    { encoding: 'utf8', windowsHide: true }));
assert.equal(guestRoutes.length, 1, 'Run this test with WSL 2 NAT networking');
const guestRoute = guestRoutes[0];
const virtualAdapter = adapters.find(adapter => adapter.IPv4.includes(guestRoute.gateway));
assert.ok(windowsLoopback && virtualAdapter, 'Windows loopback and the WSL NAT adapter must be active');
const guestNetwork = JSON.parse(execFileSync('wsl.exe', ['-d', distro, '--', 'ip', '-j', '-4', 'addr', 'show', 'dev', guestRoute.dev],
    { encoding: 'utf8', windowsHide: true }));
const guestAddress = guestNetwork[0].addr_info.find(info => info.scope === 'global').local;
const guestPeer = observed('wsl.exe', ['-d', distro, '--', 'python3', '-u', 'systemwide/windows/tests/udp_peer.py', guestAddress]);

await mkdir(work, { recursive: true });
const directory = await mkdtemp(join(work, 'windows-uplink-'));
const configFile = join(directory, 'paths.json');
const stopFile = join(directory, 'stop');

async function testWslGateway(paths) {
    const token = randomBytes(32).toString('hex');
    const gateway = observed('wsl.exe', ['-d', distro, '--', 'python3', '-u', 'systemwide/windows/tests/udp_peer.py', loopback, 'manual']);
    const relay = observed('wsl.exe', ['-d', distro, '--', 'python3', '-u', 'systemwide/windows/tests/udp_peer.py', guestAddress]);
    const config = join(directory, 'wsl-path.json');
    const windowsConfig = join(directory, 'windows-path.json');
    const rendezvousStop = join(directory, 'stop-rendezvous');
    let helper;
    let connector;
    try {
        const gatewayEndpoint = await waitFor(gateway, row => row.port, 'WSL gateway path');
        const relayEndpoint = await waitFor(relay, row => row.port, 'WSL relay path');
        await writeFile(config, JSON.stringify({ windowsAddress: guestRoute.gateway, windowsListen: `${guestAddress}:0`,
            gatewayListen: `${loopback}:0`, gatewayPeer: `${loopback}:${gatewayEndpoint.port}`, token }));
        helper = observed('wsl.exe', ['-d', distro, '--', 'python3', '-u', 'systemwide/gateway/uplink_path.py',
            '--stop-on-eof', '--config', relative(process.cwd(), config).replaceAll('\\', '/')]);
        const { windows, gateway: local } = await waitFor(helper, row => row.kind === 'ready', 'WSL companion');
        const port = await freePort(guestRoute.gateway);
        const path = { ...paths[1], gatewayListen: `${guestRoute.gateway}:${port}`, gatewayPeer: windows.join(':'),
            relay: `${guestAddress}:${relayEndpoint.port}`, gatewayToken: token };
        await writeFile(windowsConfig, JSON.stringify([paths[0], path]));
        connector = observed(shell, ['-NoProfile', '-NonInteractive', '-File', script, '-Configuration', windowsConfig,
            '-CancelSignal', rendezvousStop]);
        const registration = await waitFor(helper, row => row.kind === 'registered', 'Windows-initiated WSL registration');
        assert.deepEqual(registration.peer, [guestRoute.gateway, port]);
        const data = randomBytes(1200).toString('hex');
        gateway.child.stdin.write(`send ${local[1]} ${data}\n`);
        await waitFor(gateway, row => row.data === data, 'opaque datagram to round-trip through WSL and Windows');
        assert.deepEqual(relay.lines.filter(row => row.bytes).map(row => row.bytes), [1200]);
        await writeFile(rendezvousStop, '');
        const exit = await connector.closed;
        assert.equal(exit.code, 0, exit.stderr);
        return { registration, relayReceipts: relay.lines, windowsEvents: connector.lines };
    } finally {
        if (connector && connector.child.exitCode === null) await writeFile(rendezvousStop, '');
        for (const child of [gateway, relay, helper, connector].filter(Boolean)) {
            child.child.stdin.end();
            await Promise.race([child.closed, delay(3000)]);
            if (child.child.exitCode === null) child.child.kill();
        }
    }
}

let bridge;
try {
    const remote = await waitFor(guestPeer, event => event.port, 'WSL UDP listener');
    const relayA = await bind();
    const aReceipts = [];
    relayA.on('message', (data, peer) => {
        aReceipts.push({ bytes: data.length, source: peer.address, sourcePort: peer.port });
        relayA.send(data, peer.port, peer.address);
    });
    const gatewayA = await bind();
    const gatewayB = await bind();
    const rogue = await bind();
    const portA = await freePort();
    const portB = await freePort();
    const paths = [
        { name: 'loopback', adapterId: windowsLoopback.AdapterId, gatewayListen: `${loopback}:${portA}`,
            gatewayPeer: `${loopback}:${gatewayA.address().port}`, relay: `${loopback}:${relayA.address().port}` },
        { name: 'wsl', adapterId: virtualAdapter.AdapterId, gatewayListen: `${loopback}:${portB}`,
            gatewayPeer: `${loopback}:${gatewayB.address().port}`, relay: `${guestAddress}:${remote.port}` }
    ];
    const args = ['-NoProfile', '-NonInteractive', '-File', script, '-Configuration', configFile, '-CancelSignal', stopFile];
    await writeFile(configFile, JSON.stringify([{ ...paths[0], adapterId: paths[1].adapterId }, paths[1]]));
    const rejected = await observed(shell, args).closed;
    assert.notEqual(rejected.code, 0);
    assert.match(rejected.stderr, /distinct Windows adapter IDs/);

    await writeFile(configFile, JSON.stringify(paths));
    bridge = observed(shell, args);
    const a = await waitFor(bridge, row => row.path === 'loopback' && row.kind === 'bound', 'loopback uplink to bind');
    const b = await waitFor(bridge, row => row.path === 'wsl' && row.kind === 'bound', 'virtual Ethernet uplink to bind');
    assert.equal(a.data.Index, windowsLoopback.Index);
    assert.equal(b.data.Index, virtualAdapter.Index);
    assert.notEqual(a.data.Index, b.data.Index);

    await Promise.all([expectEcho(gatewayA, portA, randomBytes(1200)), expectEcho(gatewayB, portB, randomBytes(1273))]);
    assert.deepEqual(aReceipts[0], { bytes: 1200, source: loopback, sourcePort: Number(a.data.source.split(':')[1]) });
    const bReceipt = await waitFor(guestPeer, row => row.bytes === 1273, 'relay to observe the Windows source');
    assert.equal(`${bReceipt.source}:${bReceipt.sourcePort}`, b.data.source);
    assert.equal(bReceipt.source, guestRoute.gateway);

    rogue.send(randomBytes(43), portA, loopback);
    await delay(150);
    assert.equal(aReceipts.length, 1, 'A different local source port must be ignored');

    guestPeer.child.stdin.write('pause\n');
    await waitFor(guestPeer, row => row.state === 'pause', 'second relay to stop replying');
    await Promise.all([
        expectEcho(gatewayA, portA, randomBytes(52)),
        assert.rejects(expectEcho(gatewayB, portB, randomBytes(61), 500), { name: 'AbortError' })
    ]);
    guestPeer.child.stdin.write('resume\n');
    await waitFor(guestPeer, row => row.state === 'resume', 'second relay to resume replying');
    await expectEcho(gatewayB, portB, randomBytes(71));
    await writeFile(stopFile, '');
    const exit = await bridge.closed;
    assert.equal(exit.code, 0, exit.stderr);
    for (const [name, up, down] of [['loopback', 1252, 1252], ['wsl', 1405, 1344]]) {
        const stats = bridge.lines.filter(event => event.path === name && event.kind === 'counters').at(-1);
        assert.equal(stats.data.toRelayBytes, up);
        assert.equal(stats.data.toGatewayBytes, down);
    }
    const reopened = await Promise.all([bind(loopback, portA), bind(loopback, portB)]);
    for (const socket of reopened) socket.close();
    const missingConfig = join(directory, 'missing-adapter.json');
    const missingStop = join(directory, 'stop-missing');
    await writeFile(missingConfig, JSON.stringify([paths[0], { ...paths[1], adapterId: 'absent-adapter' }]));
    const missing = observed(shell, ['-NoProfile', '-NonInteractive', '-File', script, '-Configuration', missingConfig,
        '-CancelSignal', missingStop]);
    try {
        await waitFor(missing, row => row.path === 'wsl' && row.kind === 'unavailable', 'missing adapter to remain offline');
        await waitFor(missing, row => row.path === 'loopback' && row.kind === 'bound', 'other adapter to stay usable');
        await expectEcho(gatewayA, portA, randomBytes(89));
        await assert.rejects(expectEcho(gatewayB, portB, randomBytes(90), 300), { name: 'AbortError' });
        assert.ok(!missing.lines.some(row => row.path === 'wsl' && row.kind === 'bound'));
    } finally {
        await writeFile(missingStop, '');
        const stopped = await missing.closed;
        assert.equal(stopped.code, 0, stopped.stderr);
    }
    const wslGateway = await testWslGateway(paths);
    await writeFile(join(directory, 'report.json'), JSON.stringify({ paths: [a, b], events: bridge.lines,
        relayAReceipts: aReceipts, relayBReceipts: guestPeer.lines, missingAdapterEvents: missing.lines, wslGateway, passed: true }, null, 2));
    console.log(`Passed adapter pin, peer filter, path recovery, counters, and Windows-initiated WSL gateway traffic. ${directory}`);
} finally {
    if (bridge?.child.exitCode === null) {
        await writeFile(stopFile, '');
        await Promise.race([bridge.closed, delay(3000)]);
        if (bridge.child.exitCode === null) bridge.child.kill();
    }
    guestPeer.child.stdin.end('stop\n');
    await Promise.race([guestPeer.closed, delay(3000)]);
    if (guestPeer.child.exitCode === null) guestPeer.child.kill();
    for (const socket of sockets) {
        try { socket.close(); } catch (error) { if (error.code !== 'ERR_SOCKET_DGRAM_NOT_RUNNING') throw error; }
    }
}
