// Can the app use a phone proxy as a second path over the SAME Wi-Fi adapter?
// Everything runs on this laptop: a file server, and a fake phone (SOCKS5 proxy). No internet used.
// Run from coursework/: node tools/phone-helper-simulation.mjs
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, mkdtemp, writeFile, unlink } from 'node:fs/promises'
import { createServer as createHttp } from 'node:http'
import { connect, createServer as createTcp } from 'node:net'
import { networkInterfaces } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

const HOME_MBPS = 25
const PHONE_MBPS = 15
const wifi = networkInterfaces()['Wi-Fi']?.find((a) => a.family === 'IPv4')?.address
assert(wifi, 'Connect Wi-Fi first')
const root = resolve('..')
const { _electron } = await import(pathToFileURL(join(root, 'node_modules/playwright/index.mjs')))
await mkdir(resolve('work/runs/downloads'), { recursive: true })
const dir = await mkdtemp(resolve('work/runs/downloads/phone-helper-'))
const body = randomBytes(40 * 1024 * 1024)
const digest = createHash('sha256').update(body).digest('hex')

function limiter(mbps) {
    let next = 0
    return async (bytes) => {
        const now = Date.now()
        next = Math.max(next, now) + (bytes * 8) / (mbps * 1000)
        if (next - now > 1) await delay(next - now)
    }
}

let homeLimit, phoneLimit, phoneMode
const phonePorts = new Set()
const phoneSockets = new Set()

const origin = createHttp(async (req, res) => {
    const headers = {
        'Accept-Ranges': 'bytes',
        ETag: '"sim"',
        'Content-Type': 'application/octet-stream'
    }
    const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '')
    const from = range ? +range[1] : 0
    const to = range?.[2] ? Math.min(+range[2], body.length - 1) : body.length - 1
    if (range) headers['Content-Range'] = `bytes ${from}-${to}/${body.length}`
    headers['Content-Length'] = to - from + 1
    res.writeHead(range ? 206 : 200, headers)
    if (req.method === 'HEAD') return res.end()
    const limit = phonePorts.has(req.socket.remotePort) ? phoneLimit : homeLimit
    let wake = () => {}
    res.on('drain', () => wake()).on('close', () => wake())
    for (let at = from; at <= to && !res.destroyed; at += 16384) {
        const piece = body.subarray(at, Math.min(at + 16384, to + 1))
        await limit(piece.length)
        if (!res.write(piece) && !res.destroyed) await new Promise((r) => (wake = r))
    }
    res.end()
})
await new Promise((r) => origin.listen(0, wifi, r))
const url = `http://${wifi}:${origin.address().port}/file.bin`

const phone = createTcp((client) => {
    if (client.remoteAddress !== wifi) return client.destroy() // This laptop only.
    phoneSockets.add(client)
    client.on('error', () => {}).on('close', () => phoneSockets.delete(client))
    if (phoneMode === 'dead') return client.destroy()
    let step = 0
    client.on('data', function onData(data) {
        if (phoneMode === 'frozen') return
        if (step++ === 0) return client.write(Buffer.from([5, 0]))
        client.off('data', onData)
        const type = data[3]
        const length = type === 1 ? 4 : data[4]
        const at = type === 1 ? 4 : 5
        const host =
            type === 1
                ? [...data.subarray(4, 8)].join('.')
                : data.subarray(5, 5 + length).toString()
        const upstream = connect(
            { host, port: data.readUInt16BE(at + length), localAddress: wifi },
            () => {
                phonePorts.add(upstream.localPort)
                client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]))
                client.on('data', (d) => upstream.write(d))
                upstream.on('data', (d) => phoneMode !== 'frozen' && client.write(d))
            }
        )
        upstream
            .on('error', () => client.destroy())
            .on('close', () => phoneMode !== 'frozen' && client.destroy())
        client.on('close', () => upstream.destroy())
    })
})
await new Promise((r) => phone.listen(0, wifi, r))

const results = []
for (const scenario of [
    'home only',
    'home + phone',
    'phone dies midway',
    'phone freezes midway',
    'phone off from the start'
]) {
    homeLimit = limiter(HOME_MBPS)
    phoneLimit = limiter(PHONE_MBPS)
    phoneMode = scenario === 'phone off from the start' ? 'dead' : 'ok'
    const run = join(dir, scenario.replaceAll(/\W+/g, '-'))
    const files = join(run, 'files')
    const profile = join(run, 'profile')
    await mkdir(files, { recursive: true })
    await mkdir(profile)
    await writeFile(
        join(profile, 'app-settings.json'),
        JSON.stringify({
            destinationDir: files,
            networkPreferences: {
                Phone: {
                    proxy: { enabled: true, type: 'socks5', host: wifi, port: phone.address().port }
                }
            }
        })
    )
    const links = [
        `Home=${wifi}==wifi=Wi-Fi`,
        ...(scenario === 'home only' ? [] : [`Phone=${wifi}==usb=Wi-Fi`])
    ]
    const app = await _electron.launch({
        args: [root],
        cwd: root,
        env: {
            ...process.env,
            WIFIANALYZER_USER_DATA: profile,
            WIFIANALYZER_E2E_HIDE_WINDOW: '1',
            WIFIANALYZER_E2E_INTERFACES: links.join(',')
        }
    })
    const result = { scenario }
    try {
        const page = await app.firstWindow()
        const field = page.getByRole('textbox', { name: 'File URL' })
        await field.waitFor()
        await field.fill(url)
        await page.getByRole('button', { name: 'Download file' }).click()
        const start = Date.now()
        let file
        while (!file) {
            const alerts = await page.locator('.fdbt-link-form [role=alert]').allTextContents()
            if (alerts.length) throw new Error(alerts.join(' '))
            const state = (await page.evaluate(() => window.wifianalyzer.listDownloads()))[0]?.state
            if (state?.status === 'error') throw new Error(state.error)
            if (Date.now() - start > 60_000)
                throw new Error(
                    `Not finished after 60 s (${state?.status}, ${state?.bytesDownloaded} bytes)`
                )
            if (
                phoneMode === 'ok' &&
                scenario.includes('midway') &&
                state?.bytesDownloaded > body.length * 0.35
            ) {
                phoneMode = scenario.includes('dies') ? 'dead' : 'frozen'
                if (phoneMode === 'dead') for (const socket of phoneSockets) socket.destroy()
            }
            ;[file] = await page.evaluate(() => window.wifianalyzer.listHistory())
            await delay(100)
        }
        result.seconds = +((file.completedAt - file.startedAt) / 1000).toFixed(1)
        result.megabytes = Object.fromEntries(
            file.networks.map((n) => [n.id, +(n.bytesDownloaded / 1048576).toFixed(1)])
        )
        const hash = createHash('sha256')
        for await (const piece of createReadStream(file.destinationPath)) hash.update(piece)
        result.fileCorrect = hash.digest('hex') === digest
        await unlink(file.destinationPath)
    } catch (error) {
        result.failed = error.message.split('\n')[0]
    } finally {
        await app.close()
        for (const socket of phoneSockets) socket.destroy()
    }
    results.push(result)
    console.log(JSON.stringify(result))
}
await writeFile(join(dir, 'result.json'), JSON.stringify(results, null, 2))
origin.closeAllConnections()
origin.close()
phone.close()
