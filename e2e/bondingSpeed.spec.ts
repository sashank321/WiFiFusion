import { expect, LAN_ADDRESS, NETWORKS, test } from './fixtures'
import { isProbe } from './origin'

test.use({
  // Clear the fixture's accelerated timings and small blocks to use the engine defaults.
  appEnv: {
    WIFIANALYZER_E2E_BLOCK_BYTES: '',
    WIFIANALYZER_E2E_HEDGE_MS: '',
    WIFIANALYZER_E2E_STALL_MS: '',
    WIFIANALYZER_E2E_RETRY_BASE_MS: '',
    WIFIANALYZER_E2E_SERVER_BUSY_MS: ''
  }
})

test('a second adapter that accepts connections but sends no data cannot hold up the last ranges', async ({
  wifianalyzer,
  serve
}) => {
  test.skip(!LAN_ADDRESS, 'requires two routable local source addresses')
  const mib = 1024 ** 2
  const origin = await serve({ size: 12 * mib, sourceBytesPerSecond: { '127.0.0.1': 10 * mib } })
  origin.setRule(({ from, range }) =>
    from === LAN_ADDRESS && !isProbe(range) ? 'stallHeaders' : 'ok'
  )
  await wifianalyzer.start(origin.url(), origin.sha256, {
    networks: ['a', 'b'],
    connections: 'auto'
  })
  const file = await wifianalyzer.waitForHttpStatus('completed')
  expect(origin.chunkRequests().some((request) => request.from === LAN_ADDRESS)).toBe(true)
  expect(file.networks.find((path) => path.id === 'a')?.bytesDownloaded).toBe(12 * mib)
  expect(file.completedAt).toBeDefined()
  const elapsed = file.completedAt! - file.startedAt
  await test.info().attach('silent-link-ms', { body: String(elapsed) })
  expect(elapsed).toBeLessThan(2000)
})

const profiles = [
  [24, 4, 3],
  [64, 4, 8],
  [128, 16, 4]
]
// This comparison writes three full copies of the 758 MiB benchmark, so run it on demand.
if (process.env.WIFIANALYZER_E2E_LARGE === '1') profiles.push([758, 16, 8])

for (const [sizeMiB, rateA, rateB] of profiles) {
  test(`${sizeMiB} MiB on ${rateA} + ${rateB} MiB/s is carried whole by both paths, at least 15 percent faster off CI`, async ({
    wifianalyzer,
    serve
  }, testInfo) => {
    const slowestMs = Math.ceil((sizeMiB / Math.min(rateA, rateB)) * 1000)
    test.setTimeout(Math.max(120_000, slowestMs * 4))
    test.skip(!LAN_ADDRESS, 'requires two routable local source addresses')
    const mib = 1024 ** 2
    const origin = await serve({
      size: sizeMiB * mib,
      sourceBytesPerSecond: { '127.0.0.1': rateA * mib, [LAN_ADDRESS!]: rateB * mib }
    })
    const modes = [['a'], ['a', 'b'], ['b']]
    const durations: number[] = []
    const totalMs: number[] = []
    const verifiedBytes: Record<string, number>[] = []
    const expectedSha = origin.sha256
    for (let index = 0; index < modes.length; index++) {
      const slot = (index + testInfo.repeatEachIndex) % modes.length
      const networks = modes[slot]
      const firstRequest = origin.log.length
      const started = Date.now()
      const id = await wifianalyzer.start(origin.url(), expectedSha, {
        networks,
        connections: 'auto'
      })
      await expect
        .poll(async () => (await wifianalyzer.api.listHistory()).some((file) => file.id === id), {
          timeout: Math.max(60_000, slowestMs * 2)
        })
        .toBe(true)
      const file = (await wifianalyzer.api.listHistory()).find((file) => file.id === id)!
      const sentByAddress = new Map<string, number>()
      for (const request of origin.chunkRequests()) {
        if (request.n <= firstRequest || !request.bytesSent) continue
        sentByAddress.set(request.from, (sentByAddress.get(request.from) ?? 0) + request.bytesSent)
      }
      expect([...sentByAddress.keys()].sort()).toEqual(networks.map((id) => NETWORKS[id]).sort())
      for (const path of file.networks.filter((path) => path.bytesDownloaded > 0)) {
        expect(sentByAddress.get(NETWORKS[path.id])).toBeGreaterThanOrEqual(path.bytesDownloaded)
      }
      expect(
        file.networks
          .filter((path) => path.bytesDownloaded > 0)
          .map((path) => path.id)
          .sort()
      ).toEqual(networks)
      if (file.completedAt === undefined || file.completedAt <= file.startedAt) {
        throw new Error('Completed transfer is missing a valid duration')
      }
      expect(file.bytesDownloaded).toBe(sizeMiB * mib)
      expect(file.networks.reduce((sum, path) => sum + path.bytesDownloaded, 0)).toBe(
        file.bytesDownloaded
      )
      durations[slot] = file.completedAt - file.startedAt
      totalMs[slot] = file.completedAt - started
      verifiedBytes[slot] = Object.fromEntries(
        file.networks.map((path) => [path.id, path.bytesDownloaded])
      )
    }
    const ratio = Math.min(durations[0], durations[2]) / durations[1]
    const result = {
      sizeMiB,
      rateA,
      rateB,
      pathAMs: durations[0],
      combinedMs: durations[1],
      pathBMs: durations[2],
      totalMs,
      combinedPathBytes: verifiedBytes[1],
      ratio
    }
    await test.info().attach('controlled-throughput', {
      body: JSON.stringify(result),
      contentType: 'application/json'
    })
    // Shared CI runners are too uneven to time. There the bytes and hashes above are the test;
    // run `npm run benchmark:bonding` on a quiet computer for the speed.
    if (!process.env.CI) expect(ratio, JSON.stringify(result)).toBeGreaterThanOrEqual(1.15)
  })
}
