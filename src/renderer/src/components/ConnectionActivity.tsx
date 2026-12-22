import { Activity, Cable, Network, Usb, Wifi } from 'lucide-react'
import { useFormatSpeed } from '../hooks/useFormatSpeed'
import { useNetworkVisuals } from '../hooks/useNetworkVisuals'
import { useAppStore } from '../store/useAppStore'
import { NetworksMenu } from './NetworksMenu'
import { Button } from './ui/button'

const kinds = {
  wifi: { icon: Wifi, label: 'Wi-Fi' },
  ethernet: { icon: Cable, label: 'Ethernet' },
  usb: { icon: Usb, label: 'USB tether' },
  bridge: { icon: Network, label: 'Network bridge' },
  other: { icon: Network, label: 'Network adapter' }
}

export function ConnectionActivity(): React.JSX.Element {
  const adapters = useAppStore((store) => store.interfaces)
  const status = useAppStore((store) => store.interfacesStatus)
  const loadInterfaces = useAppStore((store) => store.loadInterfaces)
  const downloads = useAppStore((store) => store.downloads)
  const openSettings = useAppStore((store) => store.openSettings)
  const visualFor = useNetworkVisuals()
  const formatSpeed = useFormatSpeed()

  const speeds = new Map<string, number>()
  for (const download of Object.values(downloads)) {
    if (download.status !== 'downloading') continue
    for (const network of download.networks) {
      speeds.set(network.id, (speeds.get(network.id) ?? 0) + network.speedBytesPerSec)
    }
  }
  const total = [...speeds.values()].reduce((sum, speed) => sum + speed, 0)
  const visibleAdapters = [...adapters].sort(
    (a, b) => (speeds.get(b.id) ?? 0) - (speeds.get(a.id) ?? 0)
  )

  return (
    <section className="fdbt-panel fdbt-connections" aria-labelledby="fdbt-connections-title">
      <header className="fdbt-panel-heading">
        <h2 id="fdbt-connections-title">Connections</h2>
        <NetworksMenu speeds={speeds} onOpenLimits={(network) => openSettings(network, false)} />
      </header>
      <div className="fdbt-rate">
        <div>
          <p>Download speed</p>
          <strong>{total > 0 ? formatSpeed(total) : 'Idle'}</strong>
        </div>
        <Activity size={22} aria-hidden="true" />
      </div>
      {visibleAdapters.length ? (
        <ul className="fdbt-adapters">
          {visibleAdapters.map((adapter) => {
            const visual = visualFor(adapter.id, adapter.kind, adapter.displayName)
            const kind = kinds[adapter.kind]
            const Icon = kind.icon
            const speed = speeds.get(adapter.id) ?? 0
            return (
              <li key={adapter.id} className="fdbt-adapter">
                <span
                  className="fdbt-adapter-icon"
                  style={{ color: visual.text, background: visual.bg }}
                >
                  <Icon size={15} aria-hidden="true" />
                </span>
                <div className="fdbt-adapter-copy">
                  <span title={visual.name}>{visual.name}</span>
                  <small>
                    {kind.label}
                    {adapter.hasGateway === false ? ' · No gateway' : ''}
                  </small>
                </div>
                <span className="fdbt-adapter-rate">{speed > 0 ? formatSpeed(speed) : 'Idle'}</span>
              </li>
            )
          })}
        </ul>
      ) : (
        <div className="fdbt-adapter-empty">
          <p>
            {status === 'error'
              ? 'Network scan unavailable'
              : status === 'ready'
                ? 'No adapters detected'
                : 'Checking for adapters…'}
          </p>
          {(status === 'ready' || status === 'error') && (
            <Button type="button" size="sm" variant="outline" onClick={() => void loadInterfaces()}>
              Refresh
            </Button>
          )}
        </div>
      )}
    </section>
  )
}
