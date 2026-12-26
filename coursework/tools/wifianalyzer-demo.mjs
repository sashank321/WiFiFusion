import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

const [checkout, wifiAddress, tetherAddress] = process.argv.slice(2)
const root = resolve(checkout)
const { _electron: electron } = await import(
    pathToFileURL(join(root, 'node_modules/playwright/index.mjs'))
)
await mkdir(resolve('work/runs/downloads'), { recursive: true })
const artifacts = await mkdtemp(resolve('work/runs/downloads', 'wifianalyzer-live-'))
const profile = join(artifacts, 'profile')
const downloads = join(artifacts, 'downloads')
const reportPath = join(artifacts, 'report.json')
const longRun = process.env.FDBT_BENCHMARK_FULL === '1'
const testFile = longRun
    ? {
          name: 'node-v22.14.0.tar.gz',
          bytes: 99021705,
          sha256: '6c4e31ed5702dc45cfd8c435af56a36a474427e1bd7afe74c346136060beba8a'
      }
    : {
          name: 'node-v22.14.0-win-x64.zip',
          bytes: 34906389,
          sha256: '55b639295920b219bb2acbcfa00f90393a2789095b7323f79475c9f34795f217'
      }
const url = `https://nodejs.org/dist/v22.14.0/${testFile.name}`
const expected = testFile.sha256
const query = promisify(execFile)
const report = { checkout: root, profile, url, expectedSha256: expected, runs: [] }
console.log(`Demo evidence: ${artifacts}`)
await mkdir(downloads)

async function powershell(script) {
    const executable = join(process.env.WINDIR, 'System32/WindowsPowerShell/v1.0/powershell.exe')
    const { stdout } = await query(
        executable,
        ['-NoProfile', '-NonInteractive', '-Command', script],
        { windowsHide: true }
    )
    return JSON.parse(stdout.trim() || '[]')
}

async function adapterCounters() {
    return powershell(
        "ConvertTo-Json -Compress -InputObject @(Get-NetAdapterStatistics -Name 'Wi-Fi','Ethernet' | Select-Object Name,ReceivedBytes,SentBytes)"
    )
}

async function observeSockets(pid, samples, stopped) {
    assert(Number.isInteger(pid))
    while (!stopped()) {
        try {
            const sockets = await powershell(
                `ConvertTo-Json -Compress -InputObject @(Get-NetTCPConnection -OwningProcess ${pid} -State Established -ErrorAction SilentlyContinue | Where-Object RemotePort -eq 443 | Select-Object LocalAddress,RemoteAddress,RemotePort)`
            )
            for (const socket of sockets) samples.add(socket.LocalAddress)
        } catch (error) {
            report.socketSampleError ??= error.message
            return
        }
    }
}

function projectNetwork(network) {
    const { id, label, status, bytesDownloaded, retries } = network
    return { id, label, status, bytesDownloaded, retries }
}

const environment = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('WIFIANALYZER_E2E_'))
)
const app = await electron.launch({
    args: [root],
    cwd: root,
    env: { ...environment, WIFIANALYZER_USER_DATA: profile },
    timeout: 45_000
})
app.process().stderr?.on('data', (output) => console.error(String(output).trim()))
try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    const api = (method, ...args) =>
        page.evaluate(([method, args]) => window.wifianalyzer[method](...args), [method, args])
    await api('updateSettings', {
        v1ErrorReporting: false,
        autoUpdate: false,
        destinationDir: downloads
    })
    const welcome = page.getByRole('dialog')
    if (await welcome.isVisible()) {
        const next = welcome.getByRole('button', { name: 'Next' })
        while (await next.isVisible()) await next.click()
        await welcome.getByRole('button', { name: 'Start downloading' }).click()
    }

    assert.equal(
        await api('deviceBindingSupported'),
        true,
        'WiFiAnalyzer native device binding is unavailable'
    )
    const discovered = await api('listInterfaces')
    const targets = [wifiAddress, tetherAddress].map((address) => {
        const adapter = discovered.find((candidate) =>
            candidate.addresses.some((item) => item.address === address)
        )
        assert(adapter, `WiFiAnalyzer did not list the expected adapter address ${address}`)
        return { id: adapter.id, name: adapter.displayName, address }
    })
    assert.notEqual(targets[0].id, targets[1].id)
    report.adapters = targets
    const probe = await api('probeUrl', url)
    assert.equal(probe.kind, 'http')
    assert.equal(probe.supportsRanges, true)
    assert.equal(probe.totalBytes, testFile.bytes)

    const single = ['wifi-only', targets.slice(0, 1)]
    const combined = ['wifi-and-phone', targets]
    const cases = longRun
        ? [combined, single, ['phone-only', targets.slice(1)]]
        : [single, combined]
    for (const [name, selected] of cases) {
        const sources = new Set()
        const before = await adapterCounters()
        let finished = false
        const monitor = observeSockets(app.process().pid, sources, () => finished)
        let state
        try {
            const id = await api('startDownload', {
                kind: 'http',
                url: probe.finalUrl,
                requestedUrl: url,
                destinationDir: downloads,
                suggestedFileName: `${name}.${longRun ? 'tar.gz' : 'zip'}`,
                totalBytes: probe.totalBytes,
                supportsRanges: true,
                interfaceIds: selected.map((item) => item.id),
                etag: probe.etag,
                lastModified: probe.lastModified
            })
            const end = Date.now() + (longRun ? 240_000 : 120_000)
            let unreachableSince
            while (Date.now() < end) {
                const [history, live] = await Promise.all([
                    api('listHistory'),
                    api('listDownloads')
                ])
                state =
                    history.find((entry) => entry.id === id) ??
                    live.find((entry) => entry.state.id === id)?.state
                if (state?.status === 'completed' || state?.status === 'error') break
                const active =
                    state?.networks.filter((network) =>
                        selected.some((adapter) => adapter.id === network.id)
                    ) ?? []
                if (active.length && active.every((network) => network.status === 'unreachable')) {
                    unreachableSince ??= Date.now()
                    if (Date.now() - unreachableSince >= 12_000) break
                } else {
                    unreachableSince = undefined
                }
                await delay(200)
            }
            assert.equal(
                state?.status,
                'completed',
                JSON.stringify({ error: state?.error, networks: state?.networks })
            )
        } finally {
            finished = true
            await monitor
        }
        const after = await adapterCounters()
        const sha256 = createHash('sha256')
            .update(await readFile(state.destinationPath))
            .digest('hex')
        assert.equal(sha256, expected, `${name} payload checksum mismatch`)
        const seconds = (state.completedAt - state.startedAt) / 1000
        assert(seconds > 0)
        const run = {
            name,
            seconds,
            mbps: (state.bytesDownloaded * 8) / seconds / 1e6,
            sha256,
            bytes: state.bytesDownloaded,
            paths: state.networks.map(projectNetwork),
            tcpSourceAddresses: [...sources],
            windowsAdapters: after.map((adapter) => {
                const prior = before.find((item) => item.Name === adapter.Name)
                return {
                    name: adapter.Name,
                    rxBytes: adapter.ReceivedBytes - prior.ReceivedBytes,
                    txBytes: adapter.SentBytes - prior.SentBytes
                }
            })
        }
        report.runs.push(run)
        console.log(JSON.stringify(run))
        await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n')
    }

    const both = report.runs.find((run) => run.name === 'wifi-and-phone')
    const wifi = report.runs.find((run) => run.name === 'wifi-only')
    report.gainPct = (both.mbps / wifi.mbps - 1) * 100
    report.bothPathsVerified = targets.every((target) =>
        both.paths.some((path) => path.id === target.id && path.bytesDownloaded > 1024 * 1024)
    )
    const downloadsButton = page.getByRole('button', { name: 'Downloads', exact: true })
    if ((await downloadsButton.count()) === 1) await downloadsButton.click()
    await page.screenshot({ path: join(artifacts, 'wifianalyzer-demo.png') })
    assert(
        report.bothPathsVerified,
        'Both physical uplinks were selected, but one carried less than 1 MiB of the payload'
    )
} catch (error) {
    report.error = error.message
    throw error
} finally {
    await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n')
    await app.close()
}
