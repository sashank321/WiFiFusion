import { useEffect, useReducer, useRef, useState } from 'react';

export function bytes(value) {
  if (value == null) return '—';
  if (value < 1024) return `${value} B`;
  const index = Math.min(3, Math.floor(Math.log(value) / Math.log(1024)));
  return `${(value / 1024 ** index).toFixed(index === 3 ? 2 : 1)} ${['B', 'KiB', 'MiB', 'GiB'][index]}`;
}

export async function api(path, options) {
  const response = await fetch(path, options);
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || 'The dashboard request failed.');
  return payload;
}

const terminal = new Set(['complete', 'failed', 'cancelled']);
const initial = {
  state: 'idle', phase: 'Preparing', mode: null, links: [], total: 0, elapsed: 0,
  feed: [], plan: null, result: null, error: null, hasLog: false, caption: ''
};

function reduce(state, action) {
  if (action.type === 'reset') return { ...initial, state: 'starting', mode: action.mode };
  const next = { ...state, state: action.more ? state.state : action.state, links: [...state.links], error: action.error ?? state.error };
  const feed = [];
  for (const event of action.events) {
    const { data, kind, elapsedMs } = event;
    next.hasLog = true;
    const slot = next.links.findIndex(link => link.index === data.Index);
    const original = next.links[slot];
    const link = original ? { ...original } : null;
    const label = slot === 0 ? 'Link A' : 'Link B';
    let message;
    switch (kind) {
      case 'run_start':
        next.phase = 'Checking links';
        next.links = data.adapters.map(adapter => ({ index: adapter.Index, name: adapter.Name, type: adapter.Type,
          ip: adapter.IPv4, committed: 0, chunks: 0, failures: 0, points: [], windows: [] }));
        message = `${next.links.length} paths selected`;
        break;
      case 'connection':
        if (link) Object.assign(link, { source: data.source, remote: data.remote, pin: data.windowsUnicastIf });
        message = `${label} connected to ${data.remote}`;
        break;
      case 'probe':
        next.total = data.representation.Length;
        message = `${label} confirmed range support · ${bytes(next.total)}`;
        break;
      case 'probe_fallback':
      case 'probe_unreachable':
        message = `${label} · ${data.reason}`;
        break;
      case 'transfer_plan':
        next.plan = data;
        if (data.transport === 'single_stream') { next.total = 0; message = data.reason; }
        break;
      case 'chunk_start':
      case 'stream_start':
        next.phase = 'Downloading';
        next.started ??= elapsedMs;
        if (kind === 'stream_start') {
          next.total = data.length ?? 0;
          message = `${label} started a full response`;
        }
        break;
      case 'sample':
        next.elapsed = Math.max(0, (elapsedMs - (next.started ?? 0)) / 1000);
        if (link) Object.assign(link, { received: data.receivedBytes, mbps: data.payloadMbps, rx: data.adapterRxDelta,
          points: [...link.points.slice(-89), { time: next.elapsed, rate: data.payloadMbps }] });
        break;
      case 'chunk_complete':
        if (link) {
          link.committed += data.bytes;
          link.chunks++;
          link.windows = [...link.windows, [data.firstPayloadMs, data.finishedMs]];
        }
        message = `${label} completed bytes ${data.Start.toLocaleString()}–${data.End.toLocaleString()}`;
        break;
      case 'chunk_failure':
        if (link) link.failures++;
        message = `${label} range failed · ${data.error}`;
        break;
      case 'path_retired':
        message = `${label} stopped · unfinished range queued again`;
        break;
      case 'verification_start':
        next.phase = data.hashProvided === false ? 'Calculating checksum' : 'Verifying file';
        message = `${next.phase} · SHA-256`;
        break;
      case 'run_complete':
        next.result = data;
        next.total = data.bytes;
        next.elapsed = data.transferSeconds;
        next.links = next.links.map(item => {
          const path = data.paths.find(candidate => candidate.Index === item.index);
          return path ? { ...item, committed: path.committedBytes, chunks: path.chunks, failures: path.failures,
            mbps: path.averageMbps, rx: path.adapterRxDelta } : item;
        });
        message = data.hashVerified === false ? 'File saved and checksum calculated' : 'File saved and SHA-256 verified';
        break;
      case 'run_failed':
        next.error = data.error;
        message = `Download stopped · ${data.error}`;
        break;
      case 'run_cancelled':
        message = `Cancelled after ${bytes(data.committedBytes)} of completed ranges`;
        break;
    }
    if (link) next.links[slot] = link;
    if (message) feed.push(`${(elapsedMs / 1000).toFixed(2)} s  ·  ${message}`);
  }
  if (feed.length) next.feed = [...feed.reverse(), ...state.feed].slice(0, 18);
  return next;
}

export function overlapMs(links) {
  if (links.length !== 2) return 0;
  const [left, right] = links.map(link => link.windows);
  let a = 0, b = 0, duration = 0;
  while (a < left.length && b < right.length) {
    duration += Math.max(0, Math.min(left[a][1], right[b][1]) - Math.max(left[a][0], right[b][0]));
    if (left[a][1] <= right[b][1]) a++;
    else b++;
  }
  return duration;
}

export function useTransfer() {
  const [job, setJob] = useState(null);
  const [view, dispatch] = useReducer(reduce, initial);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const token = useRef(null);
  const userStarted = useRef(false);

  async function write(path, data) {
    token.current ??= (await api('/api/session')).token;
    return api(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-FDBT-Token': token.current },
      body: data ? JSON.stringify(data) : undefined });
  }

  useEffect(() => {
    let alive = true;
    api('/api/session').then(session => {
      if (!alive) return;
      token.current = session.token;
      if (session.latest && !userStarted.current) {
        dispatch({ type: 'reset', mode: session.latest.mode });
        setJob(session.latest);
      }
    }).catch(error => { if (alive) setError(error.message); });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (!job) return;
    const controller = new AbortController();
    let timer;
    let offset = 0;
    async function poll() {
      try {
        const snapshot = await api(`/api/run/${job.id}?offset=${offset}`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        offset = snapshot.offset;
        dispatch({ type: 'update', ...snapshot });
        setError(current => current.startsWith('Dashboard connection interrupted.') ? '' : current);
        if (!snapshot.more && terminal.has(snapshot.state)) {
          setCancelling(false);
          return;
        }
        timer = setTimeout(poll, snapshot.more ? 0 : 420);
      } catch (error) {
        if (controller.signal.aborted) return;
        setError(`Dashboard connection interrupted. Retrying. ${error.message}`);
        timer = setTimeout(poll, 850);
      }
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [job]);

  async function start(config) {
    userStarted.current = true;
    setBusy(true);
    setError('');
    try {
      const { id } = await write('/api/run', config);
      dispatch({ type: 'reset', mode: config.mode });
      setJob({ id, mode: config.mode, secondLink: config.secondLink });
    } catch (error) { setError(error.message); }
    finally { setBusy(false); }
  }

  async function cancel() {
    if (!job) return;
    setCancelling(true);
    try { await write(`/api/run/${job.id}/cancel`); }
    catch (error) { setCancelling(false); setError(error.message); }
  }

  return { view, job, error, setError, start, cancel, write, busy,
    cancelling: cancelling || view.state === 'cancelling', active: view.state !== 'idle' && !terminal.has(view.state) };
}
