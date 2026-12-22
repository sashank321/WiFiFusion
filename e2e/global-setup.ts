import { execSync } from 'node:child_process'
import { createServer, request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { networkInterfaces } from 'node:os'

/** Find a second local source address the test server can distinguish on incoming requests. */
async function findLanAddress(): Promise<string> {
  const candidate = Object.values(networkInterfaces())
    .flat()
    .find(
      (addr) => addr?.family === 'IPv4' && !addr.internal && !addr.address.startsWith('169.254.')
    )?.address
  const server = createServer((req, res) => res.end(req.socket.remoteAddress))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  try {
    // Windows can reject LAN-to-loopback routing but accept a second loopback source.
    for (const localAddress of [candidate, '127.0.0.2']) {
      if (!localAddress) continue
      const works = await new Promise<boolean>((resolve) => {
        const req = request(
          { host: '127.0.0.1', port, localAddress, family: 4, agent: false },
          (res) => {
            let address = ''
            res.setEncoding('utf8')
            res.on('data', (chunk) => {
              address += chunk
            })
            res.on('end', () => resolve(address === localAddress))
            res.on('error', () => resolve(false))
          }
        )
        req.setTimeout(2000, () => req.destroy())
        req.on('error', () => resolve(false))
        req.end()
      })
      if (works) return localAddress
    }
    return ''
  } finally {
    server.close()
  }
}

/** Tests launch the built app (out/), so build it first — a stale build tests stale code.
 * WIFIANALYZER_E2E_SKIP_BUILD=1 skips it when the build is known to be fresh (e.g. a CI step). */
export default async function globalSetup(): Promise<void> {
  process.env.WIFIANALYZER_E2E_LAN ??= await findLanAddress()
  if (process.env.WIFIANALYZER_E2E_SKIP_BUILD === '1') return
  execSync('npm run build:app', { stdio: 'inherit' })
}
