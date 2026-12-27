import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BLOCK, expect, test } from './fixtures'
import { NewsServer } from './newsServer'

// A normal build leaves Usenet out. nzb.spec.ts covers a build that includes it.

const MESSAGE = 'This version of WiFiFusion can’t download from Usenet.'

test.describe('Usenet left out @smoke', () => {
  test.skip(process.env.WIFIFUSION_USENET === '1', 'This build includes Usenet')

  test('no settings page, no server, no NZB files, and none of its network code', async ({
    wififusion,
    dirs
  }) => {
    const { api, page } = wififusion
    await page.getByRole('textbox', { name: 'Search downloads' }).waitFor()
    await page.keyboard.press('ControlOrMeta+,')
    await expect(page.getByRole('button', { name: 'Privacy' })).toBeVisible()
    await expect(page.getByRole('button', { name: /Usenet/ })).toHaveCount(0)
    await expect(api.usenetServer()).rejects.toThrow(/No handler registered/)

    const path = join(dirs.dest, 'release.nzb')
    await writeFile(path, new NewsServer({ files: [{ name: 'a', data: Buffer.alloc(9) }] }).nzb())
    await expect(api.probeUrl(path)).rejects.toThrow(MESSAGE)
    await expect(
      api.startDownload({
        kind: 'nzb',
        nzbHash: 'any',
        url: path,
        destinationDir: dirs.dest,
        suggestedFileName: 'release',
        totalBytes: 9,
        supportsRanges: true,
        interfaceIds: (await api.listInterfaces()).map((iface) => iface.id),
        etag: null,
        lastModified: null
      })
    ).rejects.toThrow(MESSAGE)

    const built = (await readdir('out', { recursive: true })).filter((name) => name.endsWith('.js'))
    expect(built.length).toBeGreaterThan(2)
    for (const name of built) {
      // Signing in to a news server, decoding articles, and the tools that repair and unpack.
      expect(await readFile(join('out', name), 'utf-8'), name).not.toMatch(/AUTHINFO|=ybegin|unrar/)
    }
  })

  test('a link to an NZB downloads it as a plain file', async ({ wififusion, serve }) => {
    const origin = await serve({ size: 2 * BLOCK })
    const url = origin.url('/release.nzb')
    expect(await wififusion.api.probeUrl(url)).toMatchObject({
      kind: 'http',
      suggestedFileName: 'release.nzb'
    })
    await wififusion.start(url, origin.sha256)
    await wififusion.waitForHttpStatus('completed')
  })

  test('a download saved by a build that had it stays, says why it stopped, and can be removed', async ({
    wififusion,
    serve,
    dirs
  }) => {
    // A saved download's manifest, to turn into an NZB's.
    const origin = await serve({ size: 16 * BLOCK })
    const reached = origin.hold(8 * BLOCK)
    const id = await wififusion.start(origin.url(), origin.sha256)
    await reached
    await wififusion.api.pauseDownload(id)
    const { destinationPath } = await wififusion.waitForStatus('paused')
    origin.release()
    await wififusion.quit()

    const data = Buffer.alloc(40 * 1024, 7)
    const nzb = new NewsServer({ files: [{ name: 'clip.bin', data }] }).nzb()
    const articles = [...nzb.toString().matchAll(/<segment bytes="(\d+)"/g)].map((m) =>
      Number(m[1])
    )
    const totalBytes = articles.reduce((sum, bytes) => sum + bytes, 0)
    const folder = `${destinationPath}-nzb`
    await mkdir(folder)
    await writeFile(join(folder, 'clip.bin'), data.subarray(0, 100))

    const saved = join(dirs.userData, 'downloads', id)
    const path = join(saved, 'manifest.json')
    const manifest = JSON.parse(await readFile(path, 'utf-8'))
    delete manifest.progress
    manifest.partialPath = folder
    Object.assign(manifest.requestPayload, { kind: 'nzb', nzbHash: 'any' })
    Object.assign(manifest.state, {
      kind: 'nzb',
      destinationPath: folder,
      totalBytes,
      bytesDownloaded: 0,
      totalBlocks: articles.length,
      nzbFiles: [{ name: 'clip.bin', bytes: totalBytes, segments: articles.length, missing: 0 }],
      missingBytes: 0,
      server: 'news.example.com'
    })
    await writeFile(path, JSON.stringify(manifest))
    await writeFile(join(saved, 'metadata.nzb'), nzb)

    await wififusion.launch()
    const find = async (): Promise<{ status: string; error?: string } | undefined> =>
      (await wififusion.all()).find((state) => state.id === id)
    expect(await find()).toMatchObject({ kind: 'nzb', status: 'paused' })
    await wififusion.api.resumeDownload(id)
    await expect.poll(find).toMatchObject({ status: 'error', error: MESSAGE })
    expect(existsSync(join(folder, 'clip.bin'))).toBe(true)

    await wififusion.api.removeDownload(id)
    await expect.poll(() => existsSync(folder)).toBe(false)
  })
})
