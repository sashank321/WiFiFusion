import { listPackage } from '@electron/asar'
import { join } from 'node:path'

// Check the actual archive, including entries marked as unpacked. A cross-platform build must
// never ship the host's unused WebRTC native binary (rc.12 shipped a macOS binary on Windows).
export default async function checkTorrentPackage(context) {
  const resources = context.packager.getResourcesDir(context.appOutDir)
  const entries = listPackage(join(resources, 'app.asar')).map((entry) =>
    entry.replaceAll('\\', '/')
  )
  const unused = entries.filter((entry) =>
    /\/node_modules\/(node-datachannel|webrtc-polyfill)(\/|$)/.test(entry)
  )
  if (unused.length) {
    throw new Error(`Unused WebRTC dependencies in packaged app: ${unused.join(', ')}`)
  }
  // Anything else in the project folder can be private, like coursework measurements.
  const extra = entries.filter(
    (entry) => !/^\/(out|resources|node_modules|package\.json|LICENSE|NOTICE\.md)(\/|$)/.test(entry)
  )
  if (extra.length) {
    throw new Error(`Files that don't belong in the packaged app: ${extra.slice(0, 10).join(', ')}`)
  }
  // Normal builds leave torrents and Telegram out, so their packages stay in devDependencies.
  const leftOut = /\/node_modules\/(webtorrent|bittorrent-tracker|telegram)(\/|$)/
  if (entries.some((entry) => leftOut.test(entry))) {
    throw new Error('A torrent or Telegram package is in the packaged app')
  }
}
