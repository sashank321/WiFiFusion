// Real download in the WiFiAnalyzer app: Wi-Fi only, then Wi-Fi + USB phone, then Wi-Fi only.
// Run from coursework/: node tools/app-two-link-download.mjs
// The combined run uses mobile data for the phone's share of a 146 MB file.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, mkdtemp, stat, unlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

const url = 'https://dl.google.com/android/repository/commandlinetools-win-11076708_latest.zip'
const expectedBytes = 153583359
const expectedSha1 = '3d2917302740f476999a091bc5558837c7a863c5' // From Google's repository2-3.xml.
const phoneId = 'Ethernet'
const wifiId = 'Wi-Fi'
const root = resolve('..')
const { _electron } = await import(pathToFileURL(join(root, 'node_modules/playwright/index.mjs')))
await mkdir(resolve('work/runs/downloads'), { recursive: true })
const dir = await mkdtemp(resolve('work/runs/downloads/app-two-link-'))
const results = []

async function sha1(path) {
    const hash = createHash('sha1')
    for await (const chunk of createReadStream(path)) hash.update(chunk)
    return hash.digest('hex')
}

for (const [index, mode] of ['wifi', 'both', 'wifi'].entries()) {
    const run = join(dir, `${index + 1}-${mode}`)
    const profile = join(run, 'profile')
    const files = join(run, 'files')
    await mkdir(profile, { recursive: true })
    await mkdir(files)
    await writeFile(
        join(profile, 'app-settings.json'),
        JSON.stringify({
            destinationDir: files,
            ...(mode === 'wifi' && { networkPreferences: { [phoneId]: { off: true } } })
        })
    )
    const app = await _electron.launch({
        args: [root],
        cwd: root,
        env: { ...process.env, WIFIANALYZER_USER_DATA: profile }
    })
    try {
        const page = await app.firstWindow()
        const field = page.getByRole('textbox', { name: 'File URL' })
        await field.waitFor()
        assert(await page.evaluate(() => window.wifianalyzer.deviceBindingSupported()))
        const routed = (await page.evaluate(() => window.wifianalyzer.listInterfaces()))
            .filter((i) => i.hasGateway)
            .map((i) => i.id)
        assert(
            routed.includes(wifiId) && routed.includes(phoneId),
            `Both links must be connected; found ${routed}`
        )
        await field.fill(url)
        await page.getByRole('button', { name: 'Download file' }).click()
        const start = Date.now()
        let file
        let shot = false
        while (!file) {
            if (Date.now() - start > 180_000)
                throw new Error('Download did not finish in three minutes')
            const alerts = await page.locator('.fdbt-link-form [role=alert]').allTextContents()
            if (alerts.length) throw new Error(alerts.join(' '))
            const state = (await page.evaluate(() => window.wifianalyzer.listDownloads()))[0]?.state
            if (state?.status === 'error') throw new Error(state.error)
            if (!shot && state?.bytesDownloaded > expectedBytes / 2) {
                await page.screenshot({ path: join(run, 'halfway.png') })
                shot = true
            }
            ;[file] = await page.evaluate(() => window.wifianalyzer.listHistory())
            await delay(200)
        }
        const seconds = (file.completedAt - file.startedAt) / 1000
        const bytes = (await stat(file.destinationPath)).size
        const result = {
            mode,
            seconds,
            mbps: +((bytes * 8) / 1e6 / seconds).toFixed(1),
            megabytes: Object.fromEntries(
                file.networks.map((n) => [n.id, +(n.bytesDownloaded / 1048576).toFixed(1)])
            ),
            fileCorrect:
                bytes === expectedBytes && (await sha1(file.destinationPath)) === expectedSha1
        }
        results.push(result)
        console.log(JSON.stringify(result))
        await page.screenshot({ path: join(run, 'finished.png') })
        if (mode === 'wifi') await unlink(file.destinationPath) // Keep only the combined run's copy.
    } finally {
        await app.close()
    }
}
await writeFile(join(dir, 'result.json'), JSON.stringify(results, null, 2))
console.log(dir)
