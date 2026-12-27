import { SAMPLE_SIZES_MB, SAMPLE_URL, type SampleSizeMB } from '@shared/types'
import { Download, Link2, SlidersHorizontal } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useAppStore } from '../store/useAppStore'
import { isLinkFile } from '@shared/linkFiles'
import { acceptedLink, describeError, toDisplayPath } from '../utils/format'
import { httpDownloadRequest } from '../utils/httpDownload'
import { Button } from './ui/button'
import { InputGroup, InputGroupAddon, InputGroupInput } from './ui/input-group'

export function QuickDownload(): React.JSX.Element {
  const openOptions = useAppStore((s) => s.openNewDownload)
  const destination = useAppStore((s) => toDisplayPath(s.destinationDir, s.homeDir))
  const [url, setUrl] = useState('')
  const [size, setSize] = useState<SampleSizeMB>(SAMPLE_SIZES_MB[0])
  const [samplePending, setSamplePending] = useState(false)
  const [phase, setPhase] = useState<'idle' | 'checking' | 'starting'>('idle')
  const busy = phase !== 'idle'
  const status = phase === 'checking' ? 'Checking link…' : 'Starting…'
  const [error, setError] = useState('')
  const pending = useRef<symbol | null>(null)
  useEffect(
    () => () => {
      pending.current = null
    },
    []
  )

  async function start(input: string, sampleSizeMB?: SampleSizeMB): Promise<void> {
    if (pending.current) return
    const link = acceptedLink(input)
    setError('')
    if (!link) {
      setError('Paste a direct file link, or choose the sample below.')
      return
    }
    if (!/^https?:\/\//i.test(link) || isLinkFile(link.split(/[?#]/)[0])) {
      openOptions(link)
      return
    }
    const token = Symbol()
    pending.current = token
    setSamplePending(sampleSizeMB !== undefined)
    setPhase('checking')
    try {
      const probe = await window.wififusion.probeUrl(link)
      if (pending.current !== token) return
      if (probe.kind !== 'http') {
        if (sampleSizeMB !== undefined) throw new Error('The sample file is unavailable.')
        openOptions(link, probe)
        return
      }
      if (probe.inlinePage && !/\.x?html?$/i.test(new URL(link).pathname)) {
        setError(
          'This link opens a web page. Copy the file’s download link, or use New download options to save the page.'
        )
        return
      }
      // A phone may disconnect or rejoin during DNS, redirects, or a slow header response.
      const [interfaces, usage] = await Promise.all([
        window.wififusion.listInterfaces(),
        window.wififusion.networkUsage()
      ])
      if (pending.current !== token) return
      const { networkPreferences, destinationDir } = useAppStore.getState()
      const probeInterface = interfaces.find((iface) =>
        iface.addresses.some(({ address }) => address === probe.localAddress)
      )
      const selected = interfaces.filter((iface) => {
        const pref = networkPreferences[iface.id]
        if (
          pref?.off ||
          (pref?.dataLimit !== undefined && (usage[iface.id] ?? 0) >= pref.dataLimit)
        )
          return false
        if (probeInterface?.hasGateway === false) return iface === probeInterface
        return iface.hasGateway !== false || Boolean(pref?.proxy?.enabled)
      })
      if (!selected.length) {
        setError(
          'No enabled internet connection is available. Check your connection or choose a network in download options.'
        )
        return
      }
      setPhase('starting')
      // For a whole-file response the successful probe is a known working first choice.
      if (!probe.supportsRanges || probe.totalBytes === null) {
        selected.sort((a, b) => Number(b === probeInterface) - Number(a === probeInterface))
      }
      const request = httpDownloadRequest(
        probe,
        destinationDir,
        selected.map((iface) => iface.id)
      )
      if (sampleSizeMB !== undefined) {
        request.sampleSizeMB = sampleSizeMB
        request.suggestedFileName = `WiFiFusion-${sampleSizeMB}MB.bin`
      }
      const id = await window.wififusion.startDownload(request)
      if (pending.current !== token) return
      setUrl('')
      useAppStore.setState({ startedUrl: link, view: { name: 'download', id } })
    } catch (cause) {
      if (pending.current === token) setError(describeError(cause))
    } finally {
      if (pending.current === token) {
        pending.current = null
        setPhase('idle')
      }
    }
  }

  return (
    <form
      className="fdbt-link-form"
      onSubmit={(event) => {
        event.preventDefault()
        void start(url)
      }}
    >
      <div className="flex items-center justify-between">
        <label htmlFor="fdbt-file-url">File URL</label>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          aria-label="New download options"
          disabled={busy}
          onClick={() => openOptions(url.trim() || undefined)}
        >
          <SlidersHorizontal aria-hidden /> Options
        </Button>
      </div>
      <InputGroup className="fdbt-link-field">
        <InputGroupAddon align="inline-start">
          <Link2 size={16} />
        </InputGroupAddon>
        <InputGroupInput
          id="fdbt-file-url"
          value={url}
          onChange={(event) => {
            setUrl(event.target.value)
            setError('')
          }}
          disabled={busy}
          placeholder="Paste a download link"
          spellCheck={false}
        />
      </InputGroup>
      <Button type="submit" className="fdbt-download-button" disabled={busy}>
        <Download aria-hidden /> {busy && !samplePending ? status : 'Download file'}
      </Button>
      <fieldset className="fdbt-sample" disabled={busy}>
        <legend>Sample size</legend>
        <div className="fdbt-size-picker">
          {SAMPLE_SIZES_MB.map((mb) => (
            <label key={mb}>
              <input
                className="sr-only"
                type="radio"
                name="sample-size"
                value={mb}
                checked={size === mb}
                onChange={() => {
                  setSize(mb)
                  setError('')
                }}
              />
              {mb} MB
            </label>
          ))}
        </div>
        <Button
          className="w-full"
          type="button"
          variant="secondary"
          disabled={busy}
          onClick={() => void start(SAMPLE_URL, size)}
        >
          {busy && samplePending ? status : 'Download sample'}
        </Button>
      </fieldset>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {phase === 'checking' && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => {
            pending.current = null
            setPhase('idle')
          }}
        >
          Cancel
        </Button>
      )}
      <small className="truncate text-muted-foreground" title={destination}>
        Save to {destination}
      </small>
    </form>
  )
}
