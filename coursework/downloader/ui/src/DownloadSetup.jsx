import { useEffect, useRef, useState } from 'react';
import SpotlightCard from './react-bits/SpotlightCard.jsx';
import StarBorder from './react-bits/StarBorder.jsx';
import { api } from './transfer.js';

const glow = 'rgba(134, 154, 214, .19)';

export default function DownloadSetup({ transfer }) {
  const { active, busy, cancelling, job, error, setError, start, cancel, write } = transfer;
  const [mode, setMode] = useState('fixture');
  const [adapters, setAdapters] = useState([]);
  const [loading, setLoading] = useState(true);
  const [inventoryError, setInventoryError] = useState('');
  const [first, selectFirst] = useState('');
  const [second, selectSecond] = useState('');
  const [secondLink, setSecondLink] = useState('wifi');
  const [baseline, setBaseline] = useState(false);
  const [url, setUrl] = useState('');
  const [sha, setSha] = useState('');
  const [savedAdapters, setSavedAdapters] = useState([]);
  const [device, selectDevice] = useState('');
  const [profile, selectProfile] = useState('');
  const [notice, setNotice] = useState('Add new networks in Windows Wi-Fi Settings.');
  const [connecting, setConnecting] = useState(false);
  const digestDetails = useRef(null);

  const fixture = mode === 'fixture';
  const blocked = active || busy || connecting;
  const wifi = adapters.filter(adapter => adapter.Type === 'Wireless80211');
  const wired = adapters.filter(adapter => adapter.Type === 'Ethernet')
    .sort((a, b) => Number(b.HasIpv4Gateway) - Number(a.HasIpv4Gateway));
  const linkA = wifi.find(adapter => adapter.IPv4 === first) ?? wifi[0];
  const alternatives = (secondLink === 'wired' ? wired : wifi).filter(adapter => adapter.Index !== linkA?.Index);
  const linkB = alternatives.find(adapter => adapter.IPv4 === second);
  const chosenDevice = savedAdapters.find(adapter => adapter.Id === device);
  const count = new Set(wifi.map(adapter => adapter.Index)).size;

  async function refresh() {
    setLoading(true);
    setInventoryError('');
    try { setAdapters(await api('/api/adapters')); }
    catch { setAdapters([]); setInventoryError('Adapter discovery unavailable'); }
    finally { setLoading(false); }
  }

  async function refreshSaved() {
    try { setSavedAdapters(await api('/api/wifi')); }
    catch { setSavedAdapters([]); setNotice('Use Windows Wi-Fi Settings to connect, then refresh here.'); }
  }

  useEffect(() => { void refresh(); }, []);
  useEffect(() => {
    if (job?.mode === 'wifi') {
      setMode('wifi');
      setSecondLink(job.secondLink === 'wired' ? 'wired' : 'wifi');
    }
  }, [job?.id]);

  async function connectSaved() {
    if (!device || !profile || blocked) return;
    setConnecting(true);
    setNotice('Requesting the connection in Windows…');
    try {
      await write('/api/wifi/connect', { id: device, profile });
      setNotice('Windows accepted the request. Refresh if the adapter is still waiting for an IP address.');
      await Promise.all([refresh(), refreshSaved()]);
    } catch (error) { setNotice(error.message); }
    finally { setConnecting(false); }
  }

  function submit(event) {
    event.preventDefault();
    if (blocked) return;
    if (fixture) { void start({ mode }); return; }
    if (!url.trim() || (sha.trim() && !/^[a-f\d]{64}$/i.test(sha.trim()))) {
      setError('Enter a file URL. Leave SHA-256 blank or enter a 64-character digest.');
      if (sha && digestDetails.current) digestDetails.current.open = true;
      return;
    }
    if (!linkA || (!baseline && !linkB)) return;
    const sources = baseline ? [linkA.IPv4] : [linkA.IPv4, linkB.IPv4];
    void start({ mode, secondLink, baseline, url: url.trim(), sha256: sha.trim(), sources });
  }

  return <section id="setup" aria-labelledby="setup-heading">
    <SpotlightCard className="panel setup-panel" theme="light" spotlightColor={glow} grain={0}>
      <header className="panel-head"><h2 id="setup-heading">New download</h2></header>
      <form id="setup-form" onSubmit={submit}>
        <fieldset className="segment" aria-label="Download mode" disabled={blocked}>
          {[['fixture', 'Test download'], ['wifi', 'Wi-Fi / USB']].map(([value, title]) => <label key={value}>
            <input name="mode" type="radio" value={value} checked={mode === value} onChange={() => { setMode(value); setError(''); }} />
            <span>{title}</span>
          </label>)}
        </fieldset>
        <p className="form-hint">{fixture ? 'Try a 16 MiB file across two local test links.' :
          baseline ? 'Use Wi-Fi alone for comparison.' : secondLink === 'wired' ? 'Enable USB tethering, refresh, then select your phone’s Ethernet adapter.'
            : 'Select two Wi-Fi adapters that can reach the same file URL.'}</p>
        {!fixture && <div id="wifi-fields" className="connection-fields">
          <label className="field">File URL<input id="file-url" type="url" value={url} onChange={event => setUrl(event.target.value)} disabled={blocked}
            required autoComplete="off" maxLength={2000} placeholder="https://example.com/file.zip" /></label>
          <label className="field">Link A · Wi-Fi
            <select id="adapter-a" value={linkA?.IPv4 ?? ''} disabled={blocked} onChange={event => { selectFirst(event.target.value); selectSecond(''); }}>
              {!wifi.length && <option value="">No active Wi-Fi adapter</option>}
              {wifi.map(adapter => <option key={`${adapter.Index}/${adapter.IPv4}`} value={adapter.IPv4}>{adapter.Name} · {adapter.IPv4}</option>)}
            </select>
          </label>
          {!baseline && <>
            <label className="field">Link B connection type<select id="second-link" value={secondLink} disabled={blocked} onChange={event => { setSecondLink(event.target.value); selectSecond(''); }}>
              <option value="wifi">Wi-Fi</option><option value="wired">USB tether / Ethernet</option>
            </select></label>
            <label className="field">Link B adapter<select id="adapter-b" value={linkB?.IPv4 ?? ''} disabled={blocked} onChange={event => selectSecond(event.target.value)}>
              <option value="">{alternatives.length ? 'Select a second adapter' : secondLink === 'wired' ? 'Enable USB tethering, then refresh' : 'Connect another Wi-Fi adapter'}</option>
              {alternatives.map(adapter => <option key={`${adapter.Index}/${adapter.IPv4}`} value={adapter.IPv4}>
                {adapter.Name} · {adapter.IPv4}{secondLink === 'wired' && adapter.Description ? ` · ${adapter.Description}` : ''}{secondLink === 'wired' && !adapter.HasIpv4Gateway ? ' · no IPv4 gateway' : ''}
              </option>)}
            </select></label>
          </>}
          <label className="checkbox"><input id="baseline" type="checkbox" checked={baseline} disabled={blocked} onChange={event => setBaseline(event.target.checked)} /> Use Link A only for comparison</label>
          <details id="wifi-control" className="options" onToggle={event => { if (event.currentTarget.open) void refreshSaved(); }}>
            <summary>Connect a Wi-Fi adapter</summary>
            <label className="field">Windows adapter<select value={device} disabled={blocked} onChange={event => { selectDevice(event.target.value); selectProfile(''); }}>
              <option value="">Select a Windows adapter</option>
              {savedAdapters.map(adapter => <option key={adapter.Id} value={adapter.Id}>{adapter.Name} · {adapter.State}{adapter.IPv4.length ? ` · ${adapter.IPv4.join(', ')}` : ''}</option>)}
            </select></label>
            <label className="field">Saved network<select value={profile} disabled={blocked} onChange={event => selectProfile(event.target.value)}>
              <option value="">{chosenDevice?.Profiles.length ? 'Choose a saved network' : 'No saved networks selected'}</option>
              {chosenDevice?.Profiles.map(name => <option key={name}>{name}</option>)}
            </select></label>
            <button className="text-action" type="button" disabled={blocked || !profile} onClick={connectSaved}>Connect selected adapter</button>
            <p className="form-hint" role="status">{notice}</p>
          </details>
          <details id="integrity-options" className="options" ref={digestDetails}>
            <summary>Expected SHA-256 <small>optional</small></summary>
            <label className="field">Reference digest<input id="file-hash" type="text" value={sha} disabled={blocked} onChange={event => setSha(event.target.value)}
              spellCheck={false} autoComplete="off" maxLength={64} placeholder="64 hexadecimal characters" /></label>
          </details>
        </div>}
        <div className="adapter-status"><span id="adapter-status" role="status">
          {loading ? 'Checking Wi-Fi adapters…' : inventoryError || `${count} active Wi-Fi adapter${count === 1 ? '' : 's'}`}
        </span><button className="text-action" type="button" disabled={loading || connecting} onClick={() => { void refresh(); if (!fixture) void refreshSaved(); }}>Refresh</button></div>
        <StarBorder as="button" type="submit" id="start" className="start-button" color="#a7bbff" duration={7} radius={12}
          backgroundColor="#27273a" textColor="#fbf8f4" borderColor="#27273a" trailLength={0.18} glow={0.22} clickPulse={false}
          disabled={blocked || (!fixture && (!linkA || (!baseline && !linkB)))}>
          <span>{active || busy ? 'Download in progress' : fixture ? 'Start test download' : baseline ? 'Start single-link download' : secondLink === 'wired' ? 'Start Wi-Fi + USB download' : 'Start dual Wi-Fi download'}</span>
          <span aria-hidden="true">↓</span>
        </StarBorder>
        {active && <button id="cancel" className="cancel-button" type="button" disabled={cancelling} onClick={cancel}>{cancelling ? 'Cancelling…' : 'Cancel download'}</button>}
        {error && <p className="form-error" id="form-error" role="alert">{error}</p>}
      </form>
    </SpotlightCard>
  </section>;
}
