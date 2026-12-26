import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, mkdtemp, writeFile, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

const root = resolve('..')
const { _electron } = await import(pathToFileURL(join(root, 'node_modules/playwright/index.mjs')))
await mkdir(resolve('work/runs/downloads'), { recursive: true })
const dir = await mkdtemp(resolve('work/runs/downloads/large-downloads-'))
const url = 'https://builds.dotnet.microsoft.com/dotnet/Sdk/8.0.404/dotnet-sdk-8.0.404-win-x64.zip'
const expected =
    'fe2a799726fafa252352e6397dd790717f7263903408ccfedb0fb275ba93f96a7840dacc7f188e94d87671313d2a48480ea8387408ed5772b43c363e2dbba1ba'
const files = {
    debian: {
        url: 'https://laotzu.ftp.acc.umu.se/debian-cd/current/amd64/iso-cd/debian-13.8.0-amd64-netinst.iso',
        algorithm: 'sha256',
        expected: '3770c7a54890f7574a68a8b402e553806a81d6bccfb379554caad3a9a857931e'
    },
    large: { url, expected },
    sample: {
        url: 'https://nodejs.org/dist/v22.14.0/node-v22.14.0.tar.gz',
        algorithm: 'sha256',
        expected: '6c4e31ed5702dc45cfd8c435af56a36a474427e1bd7afe74c346136060beba8a'
    },
    medium: {
        url: 'https://builds.dotnet.microsoft.com/dotnet/WindowsDesktop/8.0.11/windowsdesktop-runtime-8.0.11-win-x64.zip',
        expected:
            'ae6a326b18ba173423736630da90c2f67a14dc1bf28e19e757172070bebeb63218756354832fb5489e54a4c0145b7a50b3328be19cd9c298d990b76093a84ea0'
    },
    small: {
        url: 'https://builds.dotnet.microsoft.com/dotnet/Runtime/8.0.11/dotnet-runtime-8.0.11-win-x64.zip',
        expected:
            'a0ed92b8ffeb4efb61a93c3cb7c1ed66529e23cbe60b44d621b49b1cb90159866a3d921630485fc0e2b1660b2001f73752c6fa6fc9dca40145ef4549dd26a1ab'
    }
}
const schedule = process.argv.slice(2)
if (!schedule.length) schedule.push('small:ubw', 'sample:bwu', 'large:wub')
const report = { files, schedule, runs: [] }
console.log(dir)
await writeFile(join(dir, 'report.json'), JSON.stringify(report, null, 2))
for (const job of schedule) {
    const [size, modes] = job.split(':')
    const { url, expected, algorithm = 'sha512' } = files[size]
    for (const key of modes) {
        const index = report.runs.length
        const mode = { w: 'wifi', u: 'usb', b: 'wifi-and-usb' }[key]
        assert(['wifi', 'usb', 'wifi-and-usb'].includes(mode))
        const profile = join(dir, String(index), mode, 'profile')
        const destinationDir = join(dir, String(index), mode, 'files')
        await mkdir(profile, { recursive: true })
        await mkdir(destinationDir, { recursive: true })
        await writeFile(
            join(profile, 'app-settings.json'),
            JSON.stringify({
                destinationDir
            })
        )
        const app = await _electron.launch({
            args: [root],
            cwd: root,
            env: {
                ...process.env,
                WIFIANALYZER_E2E_HIDE_WINDOW: '1',
                WIFIANALYZER_USER_DATA: profile
            }
        })
        const samples = []
        try {
            const page = await app.firstWindow()
            const field = page.getByRole('textbox', { name: 'File URL' })
            await field.waitFor()
            assert(await page.evaluate(() => window.wifianalyzer.deviceBindingSupported()))
            const interfaces = await page.evaluate(() => window.wifianalyzer.listInterfaces())
            const kinds = mode === 'wifi-and-usb' ? ['wifi', 'usb'] : [mode]
            const selected = kinds.map((kind) => {
                const eligible = interfaces.filter((i) => i.kind === kind && i.hasGateway)
                assert.equal(
                    eligible.length,
                    1,
                    `Expected one routed ${kind} adapter, found ${eligible.length}`
                )
                return eligible[0].id
            })
            const preferences = Object.fromEntries(
                interfaces.map(({ id }) => [id, { off: !selected.includes(id) }])
            )
            await page.evaluate(
                (networkPreferences) => window.wifianalyzer.updateSettings({ networkPreferences }),
                preferences
            )
            await page.reload()
            await field.fill(url)
            const start = Date.now()
            await field.press('Enter')
            let file,
                nextUpdate = start + 15_000
            let lastProgressAt = start,
                highWater = 0
            while (Date.now() - start < (size === 'debian' ? 2_400_000 : 600_000)) {
                const alert = await page.locator('.fdbt-link-form [role=alert]').allTextContents()
                if (alert.length) throw new Error(alert.join(' '))
                const live = await page.evaluate(() => window.wifianalyzer.listDownloads())
                const state = live[0]?.state
                if (state)
                    samples.push({
                        ms: Date.now() - start,
                        bytes: state.bytesDownloaded,
                        streams: state.streams?.length,
                        paths: state.networks
                            .filter((n) => n.enabled)
                            .map((n) => [
                                n.id,
                                n.bytesDownloaded,
                                n.retries,
                                n.status,
                                state.streams.filter(
                                    (s) => s.interfaceId === n.id && s.status === 'downloading'
                                ).length
                            ])
                    })
                if (state?.status === 'error' || state?.status === 'paused')
                    throw new Error(state.error || state.status)
                if (Date.now() >= nextUpdate) {
                    console.log(mode, state?.bytesDownloaded ?? 0, 'bytes', samples.at(-1)?.paths)
                    await writeFile(join(profile, 'samples.json'), JSON.stringify(samples))
                    nextUpdate = Date.now() + 15_000
                }
                ;[file] = await page.evaluate(() => window.wifianalyzer.listHistory())
                if (file) break
                if (state?.bytesDownloaded > highWater) {
                    highWater = state.bytesDownloaded
                    lastProgressAt = Date.now()
                }
                if (Date.now() - lastProgressAt > 35_000)
                    throw new Error(`No byte progress for 35 seconds at ${highWater} bytes`)
                await delay(80)
            }
            assert(file, 'Timed out')
            const hash = createHash(algorithm)
            for await (const block of createReadStream(file.destinationPath)) hash.update(block)
            const digest = hash.digest('hex')
            const seconds = (file.completedAt - file.startedAt) / 1000
            assert(Number.isFinite(seconds) && seconds > 0)
            const paths = Object.fromEntries(file.networks.map((n) => [n.id, n.bytesDownloaded]))
            const result = {
                size,
                mode,
                bytes: file.bytesDownloaded,
                seconds,
                clickToFinishSeconds: (file.completedAt - start) / 1000,
                startup: (file.startedAt - start) / 1000,
                streams: file.peakStreams,
                blocks: file.totalBlocks,
                Mbps: (file.bytesDownloaded * 8) / seconds / 1e6,
                paths,
                [algorithm]: digest
            }
            assert.equal(digest, expected)
            assert.equal(file.bytesDownloaded, file.totalBytes)
            assert.equal(
                Object.values(paths).reduce((a, b) => a + b, 0),
                file.bytesDownloaded
            )
            const used = Object.keys(paths)
                .filter((id) => paths[id] > 0)
                .sort()
            assert(used.length && used.every((id) => selected.includes(id)))
            result.validForComparison = used.length === selected.length
            await writeFile(join(profile, 'samples.json'), JSON.stringify(samples))
            report.runs.push(result)
            await writeFile(join(dir, 'report.json'), JSON.stringify(report, null, 2))
            console.log(
                size,
                mode,
                result.validForComparison ? 'verified' : 'fallback',
                result.Mbps.toFixed(1),
                seconds,
                result.clickToFinishSeconds,
                result.streams,
                paths['Wi-Fi'],
                paths.Ethernet
            )
            if (resolve(file.destinationPath) === join(destinationDir, url.split('/').at(-1)))
                await unlink(file.destinationPath)
        } catch (error) {
            await writeFile(join(profile, 'samples.json'), JSON.stringify(samples))
            report.failure = { index, mode, message: error.message }
            await writeFile(join(dir, 'report.json'), JSON.stringify(report, null, 2))
            throw error
        } finally {
            await app.close()
        }
    }
}
