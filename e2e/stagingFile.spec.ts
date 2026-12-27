import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { expect, test } from '@playwright/test'
import { DownloadFile } from '../src/main/download/downloadFile'
import { reserveDestinationPath } from '../src/main/download/paths'

// How range writes land in the one destination-side staging file, on the real file system. What
// the byte counts mean is in test/unit/blockProgress.spec.ts.

const LENGTH = 1000

test.describe('destination-side staging file', () => {
  let dir: string
  test.beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'wifianalyzer-staging-'))
  })
  test.afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  const bytes = (from: number, to: number): Buffer =>
    Buffer.from(Array.from({ length: to - from }, (_, i) => (from + i) % 251))

  test('only the .wifianalyzer file is visible until completion, and it reserves the name', async () => {
    const first = await reserveDestinationPath(dir, 'result.bin')
    const second = await reserveDestinationPath(dir, 'result.bin')
    expect(first).toBe(join(dir, 'result.bin'))
    expect(second).toBe(join(dir, 'result (1).bin'))
    expect(await readFile(`${first}.wifianalyzer`)).toHaveLength(0)
    expect(await readFile(`${second}.wifianalyzer`)).toHaveLength(0)
    await expect(readFile(first)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(second)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  test('a long name with a dot early in it is shortened, not refused', async () => {
    for (const name of [
      `St. Louis Cardinals vs Chicago Cubs full game replay ${'x'.repeat(200)}`,
      `1. ${'漢'.repeat(85)}`
    ]) {
      const first = await reserveDestinationPath(dir, name)
      const second = await reserveDestinationPath(dir, name)
      expect(Buffer.byteLength(`${basename(first)}.wifianalyzer`)).toBeLessThanOrEqual(255)
      expect(basename(second)).toBe(`${basename(first)} (1)`)
      expect(name.startsWith(basename(first))).toBe(true)
    }
    // A real extension still stays last.
    const video = await reserveDestinationPath(dir, `${'a'.repeat(300)}.mkv`)
    expect(basename(video)).toMatch(/^a+\.mkv$/)
  })

  test('out-of-order ranges and a racing hedge produce one exact file', async () => {
    const destination = join(dir, 'result.bin')
    const file = new DownloadFile(`${destination}.wifianalyzer`)
    await writeFile(file.path, '')
    const write = (position: number, data: Buffer): Promise<void> =>
      new Promise((resolve, reject) => {
        const writer = file.writer(position)
        writer.once('error', reject).once('close', resolve)
        writer.end(data)
      })
    // A later block lands first; then a primary and a hedge that began further in write over the
    // same range at once, the same bytes in whichever order the disk takes them.
    await write(500, bytes(500, LENGTH))
    await Promise.all([write(0, bytes(0, 600)), write(400, bytes(400, 600))])
    expect(await file.read(390, 20)).toEqual(bytes(390, 410))
    expect(await readFile(file.path)).toEqual(bytes(0, LENGTH))
    expect(await file.publish(destination, LENGTH, async () => {})).toBe(destination)
    await file.discard()
    expect(await readFile(destination)).toEqual(bytes(0, LENGTH))
  })

  test('publishing does not replace a final file created during the download', async () => {
    const destination = join(dir, 'result.bin')
    const file = new DownloadFile(`${destination}.wifianalyzer`)
    await writeFile(file.path, bytes(0, LENGTH))
    await writeFile(destination, 'someone else owns this name')

    const published = await file.publish(destination, LENGTH, async () => {})
    expect(published).toBe(join(dir, 'result (1).bin'))
    expect(await readFile(destination, 'utf-8')).toBe('someone else owns this name')
    expect(await readFile(published)).toEqual(bytes(0, LENGTH))
    await file.discard()
  })
})
