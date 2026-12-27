import { existsSync } from 'node:fs'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BLOCK, expect, test } from './fixtures'

// A normal build leaves Telegram out. e2e/telegram.spec.ts covers a build that includes it.

const MESSAGE = 'This version of WiFiFusion can’t download from Telegram.'

test.describe('Telegram left out @smoke', () => {
  test.skip(process.env.WIFIFUSION_TELEGRAM === '1', 'This build includes Telegram')

  test('no button, no sign-in, no downloads, and none of its code', async ({ wififusion }) => {
    const { api, page } = wififusion
    await page.getByRole('textbox', { name: 'Search downloads' }).waitFor()
    await expect(page.getByRole('button', { name: 'Telegram' })).toHaveCount(0)
    await expect(api.telegramState()).rejects.toThrow(/No handler registered/)
    await expect(
      api.startDownload({
        kind: 'telegram',
        messageId: 1,
        mediaType: 'video',
        url: 'telegram://saved-messages/1',
        destinationDir: wififusion.dirs.dest,
        suggestedFileName: 'clip.mp4',
        totalBytes: BLOCK,
        supportsRanges: true,
        interfaceIds: (await api.listInterfaces()).map((iface) => iface.id),
        etag: null,
        lastModified: null
      })
    ).rejects.toThrow(MESSAGE)

    const built = (await readdir('out', { recursive: true })).filter((name) => name.endsWith('.js'))
    expect(built.length).toBeGreaterThan(2)
    for (const name of built) {
      // GramJS's main class, and the sign-in form's link.
      expect(await readFile(join('out', name), 'utf-8'), name).not.toMatch(
        /TelegramClient|my\.telegram\.org/
      )
    }
  })

  test('a download saved by a build that had it stays, says why it stopped, and can be removed', async ({
    wififusion,
    serve,
    dirs
  }) => {
    const origin = await serve({ size: 16 * BLOCK })
    const reached = origin.hold(8 * BLOCK)
    const id = await wififusion.start(origin.url(), origin.sha256)
    await reached
    await wififusion.waitUntil((state) => state.bytesDownloaded > 0)
    await wififusion.api.pauseDownload(id)
    const { destinationPath } = await wififusion.waitForStatus('paused')
    origin.release()
    await wififusion.quit()

    // As a Telegram download is saved: the same blocks, under its own kind.
    const path = join(dirs.userData, 'downloads', id, 'manifest.json')
    const manifest = JSON.parse(await readFile(path, 'utf-8'))
    manifest.state.kind = 'telegram'
    manifest.state.networks.forEach((network: { transfer: string }) => {
      network.transfer = 'telegram'
    })
    Object.assign(manifest.requestPayload, { kind: 'telegram', messageId: 1, mediaType: 'video' })
    await writeFile(path, JSON.stringify(manifest))

    await wififusion.launch()
    const find = async (): Promise<{ status: string; error?: string } | undefined> =>
      (await wififusion.all()).find((state) => state.id === id)
    expect(await find()).toMatchObject({ kind: 'telegram', status: 'paused' })
    await wififusion.api.resumeDownload(id)
    await expect.poll(find).toMatchObject({ status: 'error', error: MESSAGE })
    expect(existsSync(`${destinationPath}.wififusion`)).toBe(true)

    await wififusion.api.removeDownload(id)
    await expect.poll(() => existsSync(`${destinationPath}.wififusion`)).toBe(false)
  })
})
