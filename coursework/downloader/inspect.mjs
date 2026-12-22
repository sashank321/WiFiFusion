import { readFileSync } from 'node:fs';

const [, , telemetryFile, format] = process.argv;
if (!telemetryFile || (format && format !== '--json')) {
    throw new Error('Usage: node downloader/inspect.mjs <download.telemetry.jsonl> [--json]');
}
const events = readFileSync(telemetryFile, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line));
const start = events.find(event => event.kind === 'run_start')?.data;
const summary = events.find(event => event.kind === 'run_complete')?.data;
if (!start || !summary) {
    throw new Error(events.find(event => event.kind === 'run_failed')?.data.error ?? 'Incomplete telemetry.');
}

const chunks = events.filter(event => event.kind === 'chunk_complete').map(event => event.data);
const coverage = chunks.toSorted((a, b) => a.Start - b.Start);
let nextOffset = 0;
for (const chunk of coverage) {
    if (chunk.Start !== nextOffset || chunk.End - chunk.Start + 1 !== chunk.bytes) {
        throw new Error('Chunk ledger has gaps, overlaps or inconsistent byte counts.');
    }
    nextOffset = chunk.End + 1;
}
if (nextOffset !== summary.bytes) throw new Error('Chunk ledger does not cover the assembled file.');

const connections = events.filter(event => event.kind === 'connection').map(event => event.data);
const byPath = summary.paths.map(path => chunks.filter(chunk => chunk.Index === path.Index));
let overlappingMs = 0;
if (byPath.length === 2) {
    const [first, second] = byPath;
    let i = 0;
    let j = 0;
    // Each path's completed body windows are chronological and do not intersect each other.
    while (i < first.length && j < second.length) {
        const a = first[i];
        const b = second[j];
        overlappingMs += Math.max(0, Math.min(a.finishedMs, b.finishedMs) - Math.max(a.firstPayloadMs, b.firstPayloadMs));
        if (a.finishedMs <= b.finishedMs) i++;
        else j++;
    }
}

const paths = summary.paths.map((path, i) => {
    const sockets = connections.filter(connection => connection.Index === path.Index);
    if (byPath[i].reduce((sum, chunk) => sum + chunk.bytes, 0) !== path.committedBytes) {
        throw new Error(`Path ${path.Index} byte totals disagree with the chunk ledger.`);
    }
    return {
        adapter: path.Name, index: path.Index, localIPv4: path.IPv4,
        winsockPinVerified: sockets.length > 0 && sockets.every(socket => socket.windowsUnicastIf === path.Index),
        completedBytes: path.committedBytes, chunks: path.chunks, failures: path.failures,
        payloadSharePct: (100 * path.committedBytes / summary.bytes).toFixed(1),
        avgMbps: path.averageMbps.toFixed(2), adapterRxDelta: path.adapterRxDelta, adapterTxDelta: path.adapterTxDelta
    };
});
if (format === '--json') {
    console.log(JSON.stringify({ mode: start.mode, bytes: summary.bytes, sha256: summary.sha256,
        transferSeconds: summary.transferSeconds, goodputMbps: summary.goodputMbps, overlappingMs, paths }));
} else {
    console.log(`${start.mode} | ${summary.bytes.toLocaleString()} bytes | ${summary.goodputMbps.toFixed(2)} Mbps | SHA-256 ${summary.sha256}`);
    console.table(paths);
    console.log(`Overlap between successful chunk body windows: ${overlappingMs.toFixed(1)} ms`);
    if (summary.fixture) console.log('Fixture mode uses software loopback paths. A physical Wi-Fi run is required for adapter evidence.');
}
