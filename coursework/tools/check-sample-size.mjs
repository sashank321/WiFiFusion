import assert from 'node:assert/strict'
import { mkdir, mkdtemp, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
const root = resolve('..')
const size = Number(process.argv[2] ?? 200)
assert([200, 500, 700].includes(size))
const { _electron } = await import(pathToFileURL(join(root, 'node_modules/playwright/index.mjs')))
await mkdir(resolve('work/runs/downloads'), { recursive: true })
const dir = await mkdtemp(resolve('work/runs/downloads/size-check-'))
const dest = join(dir, 'files'),
    profile = join(dir, 'profile')
await mkdir(dest)
await mkdir(profile)
await writeFile(join(profile, 'app-settings.json'), JSON.stringify({ destinationDir: dest }))
const app = await _electron.launch({
    args: [root],
    cwd: root,
    env: { ...process.env, WIFIANALYZER_USER_DATA: profile, WIFIANALYZER_E2E_HIDE_WINDOW: '1' }
})
try {
    const p = await app.firstWindow()
    const sample = p.getByRole('button', { name: 'Download sample' })
    await sample.waitFor()
    console.log(dir)
    await p.getByText(`${size} MB`, { exact: true }).click()
    assert(await p.getByRole('radio', { name: `${size} MB` }).isChecked())
    await p.screenshot({ path: join(dir, 'dashboard.png') })
    const start = Date.now()
    await sample.click()
    let file
    let report = 0
    while (Date.now() - start < 360000) {
        const alerts = await p.getByRole('alert').allTextContents()
        if (alerts.length && (await sample.isVisible())) throw new Error(alerts.join(' '))
        const [state] = await p.evaluate(async () =>
            (await window.wifianalyzer.listDownloads()).map((x) => x.state)
        )
        if (state?.status === 'error') throw new Error(state.error)
        if (state && Date.now() > report) {
            console.log(
                state.status,
                state.bytesDownloaded,
                state.totalBytes,
                alerts,
                state.networks
                    .filter((n) => n.enabled)
                    .map((n) => [n.id, n.status, n.bytesDownloaded])
            )
            report = Date.now() + 15000
        }
        ;[file] = await p.evaluate(() => window.wifianalyzer.listHistory())
        if (file) break
        await delay(400)
    }
    assert(file)
    const bytes = (await stat(file.destinationPath)).size
    assert.equal(bytes, size * 1024 ** 2)
    assert.equal(file.bytesDownloaded, bytes)
    assert.equal(file.fileName, `WiFiAnalyzer-${size}MB.bin`)
    const result = {
        file: file.fileName,
        bytes,
        seconds: (Date.now() - start) / 1000,
        transfer: (file.completedAt - file.startedAt) / 1000,
        networks: file.networks.map((n) => [n.id, n.bytesDownloaded])
    }
    console.log(result)
    await writeFile(join(dir, 'result.json'), JSON.stringify(result, null, 2))
    await p.screenshot({ path: join(dir, 'done.png') })
} finally {
    await app.close()
}
