import { existsSync } from 'node:fs'
import { readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BLOCK, expect, test, TORRENTS } from './fixtures'

// A normal build leaves torrents out. torrent.spec.ts and torrentProbe.spec.ts cover a build that
// includes them.

const MESSAGE = 'This version of WiFiFusion can’t download torrents.'
const MAGNET = `magnet:?xt=urn:btih:${'cd'.repeat(20)}&dn=left.out`
const PIECE = 16 * 1024

/** A .torrent of one 40 KB file. ESM-only: specs are compiled to CommonJS, so it's an import(). */
async function torrentFile(): Promise<Uint8Array> {
  const { default: bencode } = await import('bencode' as string)
  return bencode.encode({
    info: {
      name: 'clip.bin',
      length: 40 * 1024,
      'piece length': PIECE,
      pieces: Buffer.alloc(3 * 20, 1)
    }
  })
}

test.describe('torrents left out @smoke', () => {
  test.skip(TORRENTS, 'This build includes torrents')

  test('no magnet links, no .torrent files, and none of the engine', async ({
    wififusion,
    dirs
  }) => {
    const { api, page } = wififusion
    await expect(page.getByText('No downloads yet')).toBeVisible()
    await expect(page.getByText(/\.torrent|\.nzb/)).toHaveCount(0)
    await expect(api.probeUrl(MAGNET)).rejects.toThrow(MESSAGE)
    const path = join(dirs.dest, 'clip.torrent')
    await writeFile(path, await torrentFile())
    await expect(api.probeUrl(path)).rejects.toThrow(MESSAGE)
    await expect(api.torrentFiles('any')).rejects.toThrow(/No handler registered/)
    await expect(
      api.startDownload({
        kind: 'torrent',
        infoHash: 'cd'.repeat(20),
        url: MAGNET,
        destinationDir: dirs.dest,
        suggestedFileName: 'clip.bin',
        totalBytes: 40 * 1024,
        supportsRanges: true,
        interfaceIds: (await api.listInterfaces()).map((iface) => iface.id),
        etag: null,
        lastModified: null
      })
    ).rejects.toThrow(MESSAGE)

    // The OS handing one over opens nothing.
    await wififusion.evaluateMain(({ app }, link) => {
      app.emit('open-url', { preventDefault: () => undefined }, link)
    }, MAGNET)
    await expect(page.getByRole('textbox', { name: 'Link' })).toBeHidden()

    const built = (await readdir('out', { recursive: true })).filter((name) => name.endsWith('.js'))
    expect(built.length).toBeGreaterThan(2)
    for (const name of built) {
      expect(await readFile(join('out', name), 'utf-8'), name).not.toMatch(
        /\((["'])(webtorrent|fs-chunk-store|bittorrent-peerid)\1\)|No peers responded/
      )
    }
  })

  test('a link to a .torrent downloads it as a plain file', async ({ wififusion, serve }) => {
    const origin = await serve({ size: 2 * BLOCK })
    const url = origin.url('/clip.torrent')
    expect(await wififusion.api.probeUrl(url)).toMatchObject({
      kind: 'http',
      suggestedFileName: 'clip.torrent'
    })
    await wififusion.start(url, origin.sha256)
    await wififusion.waitForHttpStatus('completed')
  })

  test('a download saved by a build that had them stays, says why it stopped, and can be removed', async ({
    wififusion,
    serve,
    dirs
  }) => {
    // A saved download's manifest, to turn into a torrent's.
    const origin = await serve({ size: 16 * BLOCK })
    const reached = origin.hold(8 * BLOCK)
    const id = await wififusion.start(origin.url(), origin.sha256)
    await reached
    await wififusion.api.pauseDownload(id)
    const { destinationPath } = await wififusion.waitForStatus('paused')
    origin.release()
    await wififusion.quit()

    const partial = `${destinationPath}-torrent`
    await rename(`${destinationPath}.wififusion`, partial)
    const saved = join(dirs.userData, 'downloads', id)
    const path = join(saved, 'manifest.json')
    const manifest = JSON.parse(await readFile(path, 'utf-8'))
    delete manifest.progress
    manifest.partialPath = partial
    Object.assign(manifest.requestPayload, { kind: 'torrent', infoHash: 'cd'.repeat(20) })
    Object.assign(manifest.state, {
      kind: 'torrent',
      destinationPath: partial,
      folder: false,
      files: { chosen: 1, total: 1 },
      totalBytes: 40 * 1024,
      bytesDownloaded: 0,
      totalPieces: 3,
      pieceLength: PIECE,
      bytesUploaded: 0,
      uploadSpeedBytesPerSec: 0
    })
    manifest.state.networks.forEach((network: object) =>
      Object.assign(network, { transfer: 'torrent', bytesUploaded: 0, uploadSpeedBytesPerSec: 0 })
    )
    await writeFile(path, JSON.stringify(manifest))
    await writeFile(join(saved, 'metadata.torrent'), await torrentFile())

    await wififusion.launch()
    const find = async (): Promise<{ status: string; error?: string } | undefined> =>
      (await wififusion.all()).find((state) => state.id === id)
    expect(await find()).toMatchObject({ kind: 'torrent', status: 'paused' })
    await wififusion.api.resumeDownload(id)
    await expect.poll(find).toMatchObject({ status: 'error', error: MESSAGE })
    expect(existsSync(partial)).toBe(true)

    await wififusion.api.removeDownload(id)
    await expect.poll(() => existsSync(partial)).toBe(false)
  })
})
