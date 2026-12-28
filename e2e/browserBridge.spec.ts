import { request } from 'node:http'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BRIDGE_PORTS } from '../src/shared/browserBridge'
import { expect, test } from './fixtures'

// The local bridge the browser extension talks to. The extension is parked, so a normal build
// doesn't listen for it; the nightly run also builds with it and checks who it lets in.

const EXTENSION = process.env.WIFIFUSION_EXTENSION === '1'
const FROM_EXTENSION = { Origin: `chrome-extension://${'a'.repeat(32)}` }

interface Answer {
  status: number
  body: string
}

/** null when nothing listens there. */
function ask(
  port: number,
  path: string,
  headers: Record<string, string> = {},
  body?: string
): Promise<Answer | null> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, path, method: body === undefined ? 'GET' : 'POST', headers },
      (res) => {
        let text = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => (text += chunk))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text }))
      }
    )
    req.setTimeout(3000, () => req.destroy(new Error('No answer')))
    req.on('error', (error: NodeJS.ErrnoException) =>
      error.code === 'ECONNREFUSED' ? resolve(null) : reject(error)
    )
    req.end(body)
  })
}

/** The first port where WiFiFusion answers. Another app may hold one of them. */
async function bridgePort(): Promise<number | null> {
  for (const port of BRIDGE_PORTS) {
    const answer = await ask(port, '/ping', FROM_EXTENSION).catch(() => null)
    if (answer?.body.includes('"app":"wififusion"')) return port
  }
  return null
}

test.describe('the bridge left out @smoke', () => {
  test.skip(EXTENSION, 'This build includes the bridge')

  test('nothing listens for the browser, and the code isn’t there', async ({ wififusion }) => {
    await wififusion.page.getByRole('textbox', { name: 'Search downloads' }).waitFor()
    // The bridge would have started by the time the window is up.
    await wififusion.api.listInterfaces()
    expect(await bridgePort()).toBeNull()
    expect(await wififusion.evaluateMain(({ app }) => app.isPackaged, null)).toBe(false)

    const built = (await readdir('out', { recursive: true })).filter((name) => name.endsWith('.js'))
    expect(built.length).toBeGreaterThan(2)
    for (const name of built) {
      expect(await readFile(join('out', name), 'utf-8'), name).not.toMatch(
        /19288|setAsDefaultProtocolClient/
      )
    }
  })
})

test.describe('the bridge', () => {
  test.skip(!EXTENSION, 'Needs a build with WIFIFUSION_EXTENSION=1')

  test('answers an extension, and keeps web pages out', async ({ wififusion }) => {
    await wififusion.page.getByRole('textbox', { name: 'Search downloads' }).waitFor()
    await expect.poll(bridgePort).not.toBeNull()
    const port = (await bridgePort())!
    const status = async (
      path: string,
      headers: Record<string, string>,
      body?: string
    ): Promise<number | undefined> => (await ask(port, path, headers, body))?.status
    const json = { 'Content-Type': 'application/json' }
    const link = JSON.stringify({ url: 'file:///etc/passwd' })

    expect(await status('/ping', { Origin: 'https://example.com' })).toBe(403)
    // A page whose own name points at this computer.
    expect(await status('/ping', { Host: `example.com:${port}` })).toBe(403)
    expect(await status('/add', { ...json, Origin: 'https://example.com' }, link)).toBe(403)
    // What a page could send without asking first.
    expect(await status('/add', { 'Content-Type': 'text/plain' }, link)).toBe(415)
    // Only web links, and only a hand-over the app itself offered.
    expect(await status('/add', { ...json, ...FROM_EXTENSION }, link)).toBe(400)
    expect(await status('/confirm', { ...json, ...FROM_EXTENSION }, '{"token":"guess"}')).toBe(410)
    expect(await status('//', FROM_EXTENSION)).toBeGreaterThanOrEqual(400)
    expect(await status('/ping', FROM_EXTENSION)).toBe(200)
  })
})
