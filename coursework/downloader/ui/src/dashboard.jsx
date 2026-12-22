import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import Grainient from './react-bits/Grainient.jsx';
import PillNav from './react-bits/PillNav.jsx';
import SpotlightCard from './react-bits/SpotlightCard.jsx';
import StarBorder from './react-bits/StarBorder.jsx';
import AnimatedList from './react-bits/AnimatedList.jsx';
import BlurText from './react-bits/BlurText.jsx';
import CountUp from './react-bits/CountUp.jsx';
import DownloadSetup from './DownloadSetup.jsx';
import TransferChart from './TransferChart.jsx';
import { bytes, overlapMs, useTransfer } from './transfer.js';
import './studio.css';

const gradientColors = ['#f8f3ec', '#eaebf1', '#c3cae7', '#818fc6', '#4c5797', '#48458f'];
const nav = [{ label: 'Download', href: '#setup' }, { label: 'Telemetry', href: '#telemetry' }, { label: 'Evidence', href: '#evidence' }];
const glow = 'rgba(134, 154, 214, .23)';

function runLabel(view, cancelling) {
  if (cancelling) return 'Cancelling';
  if (view.state === 'idle') return 'Ready';
  if (view.state === 'failed') return 'Download failed';
  if (view.state === 'cancelled') return 'Cancelled';
  if (view.state !== 'complete') return view.phase;
  if (view.result?.transport === 'single_stream') return 'Single-link complete';
  const dualEvidence = view.mode === 'wifi' && view.links.length === 2 && overlapMs(view.links) > 0 &&
    view.links.every(link => link.pin === link.index && link.committed > 0);
  if (dualEvidence) return 'Both links delivered';
  return 'Complete';
}

function Hero() {
  const query = '(max-width: 650px)';
  const [compact, setCompact] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const media = matchMedia(query);
    const refresh = () => setCompact(media.matches);
    media.addEventListener('change', refresh);
    return () => media.removeEventListener('change', refresh);
  }, []);
  return <section className="opening" aria-labelledby="page-title">
    <div className="opening-art" aria-hidden="true">
      <Grainient className="opening-grain" colors={gradientColors} angle={268} speed={0.16} flow={0.16} softness={1}
        silk={0.16} grainAmount={0.085} grainAnimated={false} clickSwirl={false} interactive={false} intro={false} dpr={1} />
    </div>
    <header className="opening-header">
      <a className="brand" href="#top"><span className="brand-mark" aria-hidden="true"><i /><i /><i /></span> WiFiAnalyzer</a>
      <PillNav theme="light" size="sm" items={nav} surface="glass" intro={false} collapse={compact ? 'always' : 'auto'} ariaLabel="Dashboard sections" />
    </header>
    <div className="opening-copy">
      <p className="product-name">FDBT download console</p>
      <h1 id="page-title">One file.<br /><em>Two connections.</em></h1>
      <BlurText className="opening-description" text="Combine Wi-Fi and USB tethering to download a file and see what each link delivers." delay={50} distance={8} blur={4} stepDuration={0.25} />
      <StarBorder as="a" href="#setup" className="opening-action" radius={11} duration={8} backgroundColor="#f9f6f3" textColor="#242438" borderColor="#8c8ca0"
        color="#778bd0" glow={0.12} clickPulse={false}>
        <span>Set up a download</span> <span aria-hidden="true">↘</span>
      </StarBorder>
    </div>
  </section>;
}

function StatusBand({ view, cancelling }) {
  return <SpotlightCard className="status-band" theme="light" spotlightColor={glow} grain={0}>
    <span className="run-status" id="run-status" data-state={view.state} role="status"><i />{runLabel(view, cancelling)}</span>
    <span className="status-mode">{view.mode === 'fixture' ? 'Test download' : view.plan?.transport === 'single_stream' ? 'Single-link fallback' : view.mode === 'wifi' ? 'Physical connections' : 'Local dashboard'}</span>
    <a href="#telemetry">Transfer details <span aria-hidden="true">↘</span></a>
  </SpotlightCard>;
}

function Metric({ id, label, value, unit, decimals, complete }) {
  return <div className="metric">
    <span>{label}</span>
    <strong id={id}>{value == null ? '—' : complete ? <CountUp to={value} from={0} decimals={decimals} duration={0.32} trigger="load" /> : value.toFixed(decimals)}</strong>
    <small>{unit}</small>
  </div>;
}

function LinkDetails({ view }) {
  const links = view.links;
  return <section id="links" aria-labelledby="links-title">
    <SpotlightCard className="panel" theme="light" spotlightColor={glow} grain={0}>
      <header className="panel-head"><h2 id="links-title">Link details</h2></header>
      {links.length ? <div className="links-grid" id="paths">
        {links.map((link, index) => <SpotlightCard theme="light" className="link-panel" grain={0} spotlightColor={glow} key={link.index}>
          <div className="link-title"><span className={`link-letter link-${index === 0 ? 'a' : 'b'}`}>{index === 0 ? 'A' : 'B'}</span><strong>{link.name}</strong></div>
          <p className="endpoint">{link.source ? `${link.source} → ${link.remote}` : link.ip}</p>
          <dl>
            <div><dt>Interface pin</dt><dd>{link.index < 0 ? 'Loopback' : link.pin === link.index ? `Verified · ${link.pin}` : 'Waiting'}</dd></div>
            <div><dt>Payload speed</dt><dd>{link.mbps == null ? '—' : `${link.mbps.toFixed(1)} Mbps`}</dd></div>
            <div><dt>Delivered</dt><dd>{bytes(link.committed)}</dd></div>
            <div><dt>Chunks / errors</dt><dd>{link.chunks} / {link.failures}</dd></div>
            <div><dt>Adapter RX</dt><dd>{bytes(link.rx)}</dd></div>
          </dl>
        </SpotlightCard>)}
      </div> : <p id="paths" className="empty-note">Adapter, speed, and byte counts appear when a download starts.</p>}
    </SpotlightCard>
  </section>;
}

function Telemetry({ view }) {
  const { links, total, result, plan, elapsed } = view;
  const completed = links.reduce((sum, link) => sum + (plan?.transport === 'single_stream' && !result
    ? Math.max(link.committed, link.received ?? 0) : link.committed), 0);
  const rate = result?.goodputMbps ?? (links.some(link => link.points.length) ? links.reduce((sum, link) => sum + (link.mbps ?? 0), 0) : null);
  const percent = result ? 100 : total ? Math.min(100, 100 * completed / total) : null;
  return <section id="telemetry" aria-labelledby="telemetry-title">
    <SpotlightCard className="panel telemetry-panel" theme="light" spotlightColor={glow} grain={0}>
      <header className="panel-head telemetry-head">
        <h2 id="telemetry-title">Transfer telemetry</h2><div className="chart-key"><span className="key-a">Link A</span><span className="key-b">Link B</span></div>
      </header>
      <div className="metrics">
        <Metric id="goodput" label={result ? 'Average goodput' : 'Throughput'} value={rate} unit="Mbps" decimals={1} complete={Boolean(result)} />
        <Metric id="progress-value" label="Complete" value={percent} unit="%" decimals={0} complete={Boolean(result)} />
        <Metric id="elapsed" label="Elapsed" value={elapsed || null} unit="s" decimals={1} complete={Boolean(result)} />
      </div>
      <TransferChart links={links} result={result} />
      <div className="progress-line"><progress id="download-progress" value={result ? total || 1 : total ? completed : view.started == null ? 0 : undefined}
        max={total || 1} aria-label="Downloaded bytes" /><span>{total ? `${bytes(completed)} / ${bytes(total)}` : `${bytes(completed)} delivered`}</span></div>
    </SpotlightCard>
  </section>;
}

function Evidence({ view, job }) {
  const { result, state } = view;
  const verified = result && result.hashVerified !== false;
  const root = job ? `/api/run/${job.id}` : '';
  const overlap = overlapMs(view.links);
  const outcome = state === 'cancelled' ? 'Download cancelled' : state === 'failed' ? 'File unavailable'
    : verified ? 'SHA-256 verified' : result ? 'SHA-256 calculated' : 'Awaiting completion';
  const detail = state === 'cancelled' ? 'The unfinished file was removed. Recorded telemetry is still available.'
    : state === 'failed' ? view.error : result ? [result.fallbackReason, overlap > 0 ? `${(overlap / 1000).toFixed(2)} s of overlap between links.` : '',
      verified ? 'The file matches the expected digest.' : 'No reference digest was supplied.'].filter(Boolean).join(' ')
      : 'The finished file and its download logs appear here.';
  return <section id="evidence" aria-labelledby="evidence-title">
    <SpotlightCard className="panel evidence-panel" theme="light" spotlightColor={glow} grain={0}>
      <header className="panel-head"><h2 id="evidence-title">File &amp; evidence</h2></header>
      <div className="evidence-body">
        <p id="integrity" className="integrity" data-verified={Boolean(verified)}>{outcome}</p>
        {result && <p className="file-title">{result.fileName || 'download.bin'} · {bytes(result.bytes)}</p>}
        <p className="empty-note">{detail}</p>
        {result && <code id="result-hash">{result.sha256}</code>}
        {root && <div className="evidence-links">
          {result && state === 'complete' && <StarBorder as="a" id="file-link" className="file-action" href={`${root}/file`} radius={10} duration={7}
            color="#9cb1f6" backgroundColor="#333750" textColor="#fff" borderColor="#333750" glow={0.16} clickPulse={false}>
            <span>Save file</span><span aria-hidden="true">↓</span>
          </StarBorder>}
          {view.hasLog && <a id="telemetry-link" href={`${root}/telemetry`}>Telemetry JSONL ↓</a>}
          {view.hasLog && job.mode === 'fixture' && <a id="origin-link" href={`${root}/origin`}>Test server log ↓</a>}
        </div>}
      </div>
    </SpotlightCard>
  </section>;
}

function Events({ view }) {
  return <SpotlightCard className="panel events-panel" theme="light" spotlightColor={glow} grain={0}>
    <details id="events-panel">
      <summary>Transfer events</summary>
      <div className="events-list" id="event-list">
        {view.feed.length ? <AnimatedList theme="light" items={view.feed} width="100%" maxHeight={245} frame={false}
          animation="none" enableArrowNavigation={false} selectOnHover={false} showGradients={false} gap={4} radius={8} />
          : <p className="empty-note">No transfer events yet.</p>}
      </div>
    </details>
  </SpotlightCard>;
}

function Dashboard() {
  const transfer = useTransfer();
  return <main id="top" className="app-shell">
    <a className="skip-link" href="#setup">Skip to download setup</a>
    <Hero />
    <StatusBand view={transfer.view} cancelling={transfer.cancelling} />
    <div className="dashboard-grid">
      <div className="setup-column"><DownloadSetup transfer={transfer} /><Evidence view={transfer.view} job={transfer.job} /></div>
      <div className="transfer-column"><Telemetry view={transfer.view} /><LinkDetails view={transfer.view} /><Events view={transfer.view} /></div>
    </div>
  </main>;
}

createRoot(document.getElementById('root')).render(<Dashboard />);
