import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import { join, relative, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const shell = process.argv[2] || 'powershell.exe';
const root = resolve('work/systemwide-lab');
await mkdir(root, { recursive: true });
const temp = await mkdtemp(join(root, 'app-capture-'));
const manifest = join(temp, 'manifest.json');
const start = join(temp, 'start');
const ready = join(temp, 'ready');
const downloaded = join(temp, 'download.bin');
const capture = join(temp, 'capture');
const payload = randomBytes(2 * 1024 * 1024);
const hash = createHash('sha256').update(payload).digest('hex');
await writeFile(manifest, JSON.stringify({ series: 'local-recorder-check', application: 'browser', primaryNetwork: 'loopback',
    payloadBytes: payload.length, sha256: hash }));

const adapter = execFileSync(shell, ['-NoProfile', '-NonInteractive', '-Command',
    '([Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() | Where-Object NetworkInterfaceType -eq Loopback).Name'],
{ encoding: 'utf8', windowsHide: true }).trim();
assert.ok(adapter);
const origin = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Length': payload.length, 'Cache-Control': 'no-store' });
    let sent = 0;
    const timer = setInterval(() => {
        const next = sent + 128 * 1024;
        res.write(payload.subarray(sent, next));
        sent = next;
        if (sent === payload.length) res.end();
    }, 175);
    res.on('close', () => clearInterval(timer));
});
origin.listen(0, '127.0.0.1');
await once(origin, 'listening');

const recorder = spawn(shell, ['-NoProfile', '-NonInteractive', '-File', resolve('systemwide/windows/record_transfer.ps1'),
    '-Manifest', manifest, '-Mode', 'single', '-Round', '1', '-PrimaryAdapter', adapter, '-OutputDirectory', capture,
    '-DownloadPath', downloaded, '-ReadySignal', ready, '-StartSignal', start, '-Fixture', '-TimeoutSeconds', '20'],
{ windowsHide: true });
let stderr = '';
recorder.stderr.on('data', text => { stderr += text; });
recorder.stdout.resume();
const recorderExit = once(recorder, 'close');
try {
    const deadline = Date.now() + 15000;
    while (!existsSync(ready) && Date.now() < deadline && recorder.exitCode === null) await sleep(50);
    assert.ok(existsSync(ready), stderr || 'The recorder did not become ready');
    await writeFile(start, 'go');
    await sleep(500);
    const client = spawn('curl.exe', ['-q', '--noproxy', '*', '--fail', '--silent', '--show-error', '--max-time', '15',
        '--output', downloaded, `http://127.0.0.1:${origin.address().port}/download`], { windowsHide: true, stdio: 'ignore' });
    const [clientCode] = await once(client, 'close');
    assert.equal(clientCode, 0);
    const [recorderCode] = await recorderExit;
    assert.equal(recorderCode, 0, stderr);
    const result = JSON.parse(await readFile(join(capture, 'run.json'), 'utf8'));
    assert.equal(result.status, 'captured');
    assert.equal(result.actualSha256, hash);
    assert.equal(result.environment, 'fixture');
    assert.ok(result.elapsedMs >= 2500 && result.elapsedMs < 10_000);
    const resultPath = relative(process.cwd(), capture).replaceAll('\\', '/');
    const comparison = JSON.parse(execFileSync('wsl.exe', ['-d', 'Ubuntu', '--', 'python3', '-B',
        'systemwide/windows/compare_app_transfers.py', resultPath, '--report', `${resultPath}/comparison.json`],
    { encoding: 'utf8', windowsHide: true }));
    assert.equal(comparison.fixtureCaptures.length, 1);
    assert.deepEqual(comparison.rejectedCaptures, []);
    assert.deepEqual(comparison.comparisons, []);
    assert.equal(comparison.allAppsObservedGain, false);
    console.log(`Windows file capture passed. The comparator excluded it from live results. ${temp}`);
} finally {
    if (recorder.exitCode === null) recorder.kill();
    origin.closeAllConnections();
    origin.close();
}
