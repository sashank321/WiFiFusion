import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
const root = resolve('..')
const { _electron } = await import(pathToFileURL(join(root, 'node_modules/playwright/index.mjs')))
await mkdir(resolve('work/runs/downloads'), { recursive: true })
const dir = await mkdtemp(resolve('work/runs/downloads/quick-download-'))
const profile = join(dir, 'profile'),
    dest = join(dir, 'files')
await mkdir(dest)
await mkdir(profile)
await writeFile(join(profile, 'app-settings.json'), JSON.stringify({ destinationDir: dest }))
const app = await _electron.launch({
    args: [root],
    cwd: root,
    env: { ...process.env, WIFIANALYZER_USER_DATA: profile }
})
try {
    const page = await app.firstWindow()
    const sample = page.getByRole('button', { name: /Try sample/ })
    await sample.waitFor()
    assert.equal(await page.getByRole('dialog').count(), 0)
    const adapters = await page.evaluate(() => window.wifianalyzer.listInterfaces())
    console.log(
        dir,
        adapters.map(({ id, kind, hasGateway }) => ({ id, kind, hasGateway }))
    )
    assert(await page.evaluate(() => window.wifianalyzer.deviceBindingSupported()))
    const start = Date.now()
    await sample.click()
    let file
    while (Date.now() - start < 120_000) {
        const alert = await page.locator('[role=alert]').allTextContents()
        if (alert.length) throw new Error(alert.join(' '))
        const running = await page.evaluate(() => window.wifianalyzer.listDownloads())
        const failed = running.find(({ state }) => state.status === 'error')
        if (failed) throw new Error(failed.state.error)
        ;[file] = await page.evaluate(() => window.wifianalyzer.listHistory())
        if (file) break
        await delay(200)
    }
    assert(file, 'Download did not finish in two minutes')
    const elapsed = Date.now() - start
    const sha = createHash('sha256')
        .update(await readFile(file.destinationPath))
        .digest('hex')
    assert.equal(sha, '6c4e31ed5702dc45cfd8c435af56a36a474427e1bd7afe74c346136060beba8a')
    const report = {
        file: file.fileName,
        bytes: file.bytesDownloaded,
        sha,
        clickToFinishSeconds: elapsed / 1000,
        transferSeconds: (file.completedAt - file.startedAt) / 1000,
        adapters: adapters.map(({ id, kind, hasGateway }) => ({ id, kind, hasGateway })),
        contributions: file.networks.map(({ id, bytesDownloaded }) => ({ id, bytesDownloaded }))
    }
    console.log(JSON.stringify(report))
    await writeFile(join(dir, 'result.json'), JSON.stringify(report, null, 2))
    await page.screenshot({ path: join(dir, 'finished.png') })
    assert.equal(file.bytesDownloaded, 99021705)
    assert(file.networks.some((n) => n.bytesDownloaded > 0))
} finally {
    await app.close()
}
