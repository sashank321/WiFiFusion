import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { BLOCK, expect, test } from './fixtures'
import { sha256 } from './origin'

test('the sample picker does not start a transfer until confirmed and rejects a short source', async ({
  wififusion,
  serve,
  dirs
}) => {
  const origin = await serve({ size: 4 * BLOCK })
  await wififusion.api.updateSettings({ destinationDir: dirs.dest })
  await wififusion.relaunch({ WIFIFUSION_E2E_SAMPLE_URL: origin.url() })
  const { page } = wififusion
  await expect(page.getByRole('radio', { name: '200 MB' })).toBeChecked()
  await page.getByText('500 MB', { exact: true }).click()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByRole('radio', { name: '700 MB' })).toBeChecked()
  expect(origin.log).toHaveLength(0)
  await page.getByRole('button', { name: 'Download sample' }).click()
  await expect(page.getByRole('alert')).toContainText('cannot serve the selected size')
  expect(await wififusion.api.listDownloads()).toHaveLength(0)
  expect(await wififusion.api.listHistory()).toHaveLength(0)
})

test('a server ignoring byte ranges cannot turn a sample into a full download', async ({
  wififusion,
  serve,
  dirs
}) => {
  const origin = await serve({ size: BLOCK })
  origin.setRule(() => ({ status: 200, headers: { 'Content-Length': String(1024 ** 3) } }))
  await wififusion.api.updateSettings({ destinationDir: dirs.dest })
  await wififusion.relaunch({ WIFIFUSION_E2E_SAMPLE_URL: origin.url() })
  await wififusion.page.getByRole('button', { name: 'Download sample' }).click()
  await expect(wififusion.page.getByRole('alert')).toContainText('cannot serve the selected size')
  expect(origin.log).toHaveLength(1)
  expect(await wififusion.api.listDownloads()).toHaveLength(0)
})

// Opt in to the full 1.4 GB of disk I/O. No public server or mobile data required.
for (const size of [200, 500, 700]) {
  test(`sample saves exactly ${size} MB from a larger source`, async ({
    wififusion,
    serve,
    dirs
  }) => {
    test.skip(
      process.env.WIFIFUSION_LARGE_SAMPLES !== '1',
      'Set WIFIFUSION_LARGE_SAMPLES=1 for large files'
    )
    test.setTimeout(120_000)
    const bytes = size * 1024 ** 2
    const origin = await serve({ size: bytes + BLOCK })
    await wififusion.api.updateSettings({ destinationDir: dirs.dest })
    await wififusion.relaunch({
      WIFIFUSION_E2E_SAMPLE_URL: origin.url(),
      WIFIFUSION_E2E_BLOCK_BYTES: String(8 * 1024 ** 2),
      WIFIFUSION_E2E_STALL_MS: '20000'
    })
    const { page } = wififusion
    await page.getByText(`${size} MB`, { exact: true }).click()
    await wififusion.expectNextDownload(sha256(origin.content.subarray(0, bytes)))
    await page.getByRole('button', { name: 'Download sample' }).click()
    await expect.poll(() => wififusion.api.listHistory(), { timeout: 75_000 }).toHaveLength(1)
    const [file] = await wififusion.api.listHistory()
    expect(file.fileName).toBe(`WiFiFusion-${size}MB.bin`)
    expect(file.totalBytes).toBe(bytes)
    expect(file.bytesDownloaded).toBe(bytes)
    expect(origin.log.every(({ range }) => range?.end != null && range.end < bytes)).toBe(true)
  })
}

for (const ranges of [true, false]) {
  test(`dashboard starts a ${ranges ? 'range' : 'single-stream'} download in one submission`, async ({
    wififusion,
    serve,
    dirs
  }) => {
    const origin = await serve({ size: 12 * BLOCK, ranges })
    await wififusion.api.updateSettings({ destinationDir: dirs.dest })
    await wififusion.page.reload()
    const field = wififusion.page.getByRole('textbox', { name: 'File URL' })
    await field.fill('invalid link')
    await field.press('Enter')
    await expect(wififusion.page.getByRole('alert')).toContainText('Paste a direct file link')
    await wififusion.expectNextDownload(origin.sha256)
    await field.fill(origin.url())
    await field.press('Enter')
    await expect(
      wififusion.page.getByRole('button', { name: /Show in (Finder|folder)/ })
    ).toBeVisible()
    await expect(wififusion.page.getByRole('dialog')).toHaveCount(0)
    await expect.poll(() => wififusion.api.listHistory()).toHaveLength(1)
  })
}

test('quick download respects networks switched off and lets the user change the pick', async ({
  wififusion,
  serve,
  dirs
}) => {
  const origin = await serve({ size: 8 * BLOCK })
  const interfaces = await wififusion.api.listInterfaces()
  await wififusion.api.updateSettings({
    destinationDir: dirs.dest,
    networkPreferences: Object.fromEntries(interfaces.map(({ id }) => [id, { off: true }]))
  })
  await wififusion.page.reload()
  const field = wififusion.page.getByRole('textbox', { name: 'File URL' })
  await field.fill(origin.url())
  await field.press('Enter')
  await expect(wififusion.page.getByRole('alert')).toContainText('No enabled internet connection')
  expect(await wififusion.api.listDownloads()).toHaveLength(0)
  await wififusion.page.getByRole('button', { name: 'New download options' }).click()
  await expect(wififusion.page.getByRole('textbox', { name: 'Link', exact: true })).toHaveValue(
    origin.url()
  )
})

test('a redirect that lands on a sign-in page leaves the queue empty', async ({
  wififusion,
  serve
}) => {
  const origin = await serve({ size: BLOCK })
  origin.setRule(({ path }) =>
    path === '/file.zip'
      ? { redirect: '/login' }
      : { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
  )
  const field = wififusion.page.getByRole('textbox', { name: 'File URL' })
  await field.fill(origin.url('/file.zip'))
  await field.press('Enter')
  await expect(wififusion.page.getByRole('alert')).toContainText('opens a web page')
  expect(await wififusion.api.listDownloads()).toHaveLength(0)
  expect(await wififusion.api.listHistory()).toHaveLength(0)
})

test('a connection replaced during the file check is picked up before downloading', async ({
  wififusion,
  dirs,
  serve
}) => {
  const origin = await serve({ size: 12 * BLOCK })
  await wififusion.api.updateSettings({ destinationDir: dirs.dest })
  await wififusion.relaunch({ WIFIFUSION_E2E_INTERFACES: 'before=127.0.0.1' })
  let headers!: (res: ServerResponse) => void
  const received = new Promise<ServerResponse>((resolve) => {
    headers = resolve
  })
  const redirect = createServer((_req, res) => headers(res))
  await new Promise<void>((resolve) => redirect.listen(0, '127.0.0.1', resolve))
  try {
    const field = wififusion.page.getByRole('textbox', { name: 'File URL' })
    await wififusion.expectNextDownload(origin.sha256)
    await field.fill(`http://127.0.0.1:${(redirect.address() as AddressInfo).port}/start`)
    await field.press('Enter')
    const response = await received
    await wififusion.evaluateMain(() => {
      process.env.WIFIFUSION_E2E_INTERFACES = 'after=127.0.0.1'
    }, null)
    response.writeHead(302, { Location: origin.url() }).end()
    await expect.poll(() => wififusion.api.listHistory()).toHaveLength(1)
    const [file] = await wififusion.api.listHistory()
    expect(file.networks.find((network) => network.id === 'after')?.bytesDownloaded).toBe(
      file.totalBytes
    )
  } finally {
    redirect.closeAllConnections()
    redirect.close()
  }
})
