import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const [chromePath, shell] = process.argv.slice(2)
const evidence = resolve('work/runs/ui-previews', `fdbt-ui-review-${Date.now()}`)
await mkdir(evidence, { recursive: true })
const dashboard = spawn(process.execPath, ['./downloader/dashboard.mjs', '0'], {
    windowsHide: true,
    env: { ...process.env, FDBT_PWSH: shell }
})
const chrome = spawn(
    chromePath,
    [
        '--headless',
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-networking',
        '--remote-debugging-port=0',
        `--user-data-dir=${join(evidence, 'browser-profile')}`,
        'about:blank'
    ],
    { windowsHide: true }
)
let dashboardOutput = ''
dashboard.stdout.setEncoding('utf8').on('data', (chunk) => {
    dashboardOutput += chunk
})
dashboard.stderr.pipe(process.stderr)
chrome.stdout.resume()
chrome.stderr.resume()

async function until(check, description, timeout = 12000) {
    const deadline = Date.now() + timeout
    do {
        const value = await check()
        if (value) return value
        await delay(120)
    } while (Date.now() < deadline)
    throw new Error(`Timed out waiting for ${description}`)
}

let ws
try {
    const address = await until(
        () => dashboardOutput.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0],
        'dashboard'
    )
    const devtools = await until(async () => {
        try {
            const [port] = (
                await readFile(join(evidence, 'browser-profile', 'DevToolsActivePort'), 'utf8')
            ).split(/\r?\n/)
            const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
            return pages.find((page) => page.type === 'page')?.webSocketDebuggerUrl
        } catch {
            return null
        }
    }, 'isolated Chromium')
    ws = new WebSocket(devtools)
    await new Promise((ok, fail) => {
        ws.addEventListener('open', ok, { once: true })
        ws.addEventListener('error', fail, { once: true })
    })
    let sequence = 0
    const awaiting = new Map()
    const exceptions = []
    ws.addEventListener('message', ({ data }) => {
        const message = JSON.parse(data)
        if (message.method === 'Runtime.exceptionThrown')
            exceptions.push(message.params.exceptionDetails.text)
        const waiter = awaiting.get(message.id)
        if (waiter) {
            awaiting.delete(message.id)
            if (message.error) waiter.reject(new Error(message.error.message))
            else waiter.resolve(message.result)
        }
    })
    const cdp = (method, params = {}) =>
        new Promise((resolve, reject) => {
            const id = ++sequence
            awaiting.set(id, { resolve, reject })
            ws.send(JSON.stringify({ id, method, params }))
        })
    const evaluate = async (expression) => {
        const result = await cdp('Runtime.evaluate', {
            expression,
            returnByValue: true,
            awaitPromise: true
        })
        if (result.exceptionDetails)
            throw new Error(
                result.exceptionDetails.exception?.description ?? result.exceptionDetails.text
            )
        return result.result.value
    }
    const setViewport = (width, height) =>
        cdp('Emulation.setDeviceMetricsOverride', {
            width,
            height,
            mobile: false,
            deviceScaleFactor: 1
        })
    const capture = async (name, full = false) => {
        let clip
        if (full) {
            const { cssContentSize } = await cdp('Page.getLayoutMetrics')
            clip = {
                x: 0,
                y: 0,
                width: cssContentSize.width,
                height: cssContentSize.height,
                scale: 1
            }
        }
        const shot = await cdp('Page.captureScreenshot', {
            format: 'png',
            captureBeyondViewport: full,
            ...(clip ? { clip } : {})
        })
        await writeFile(join(evidence, `${name}.png`), Buffer.from(shot.data, 'base64'))
    }
    await cdp('Page.enable')
    await cdp('Runtime.enable')
    await setViewport(1365, 1000)
    await cdp('Page.navigate', { url: address })
    await until(
        () =>
            evaluate(
                `document.querySelector('#adapter-status')?.textContent.includes('active Wi-Fi')`
            ),
        'adapter list'
    )
    assert.equal(
        await evaluate(`getComputedStyle(document.querySelector('.opening')).isolation`),
        'isolate'
    )
    assert.ok(
        await evaluate(
            `Boolean(document.querySelector('.grainient-canvas').width > 100 && document.querySelector('.pill-nav') && document.querySelector('.star-border'))`
        )
    )
    assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth`), true)
    await capture('desktop-idle')

    await evaluate(`document.querySelector('#start').click()`)
    await until(
        () => evaluate(`document.querySelector('#run-status').dataset.state === 'complete'`),
        'verified test file',
        22000
    )
    assert.equal(
        await evaluate(`document.querySelector('#integrity').textContent.trim()`),
        'SHA-256 verified'
    )
    assert.equal(await evaluate(`document.querySelectorAll('#paths .link-panel').length`), 2)
    await until(
        () => evaluate(`document.querySelector('#progress-value').textContent.includes('100')`),
        'animated progress counter'
    )
    assert.equal(await evaluate(`document.querySelector('#chart-empty').hidden`), true)
    await evaluate(`document.querySelector('#events-panel summary').click()`)
    assert.ok(
        await evaluate(`document.querySelectorAll('#event-list .animated-list__item').length > 3`)
    )
    assert.equal(
        await evaluate(
            `getComputedStyle(document.querySelector('#event-list .animated-list__item')).opacity`
        ),
        '1'
    )
    const fileLink = await evaluate(`document.querySelector('#file-link').href`)
    const digest = await evaluate(`document.querySelector('#result-hash').textContent`)
    const file = await (await fetch(fileLink)).arrayBuffer()
    assert.equal(createHash('sha256').update(Buffer.from(file)).digest('hex'), digest)
    await capture('desktop-complete', true)

    await setViewport(390, 844)
    await until(
        () => evaluate(`document.querySelector('.pill-nav').hasAttribute('data-collapsed')`),
        'mobile navigation'
    )
    const toggle = await evaluate(
        `(() => { const box = document.querySelector('.pill-nav__toggle').getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`
    )
    const tapMenu = async () => {
        await cdp('Input.dispatchMouseEvent', {
            type: 'mousePressed',
            ...toggle,
            button: 'left',
            clickCount: 1
        })
        await cdp('Input.dispatchMouseEvent', {
            type: 'mouseReleased',
            ...toggle,
            button: 'left',
            clickCount: 1
        })
    }
    await tapMenu()
    await until(
        () =>
            evaluate(
                `document.querySelector('.pill-nav button').getAttribute('aria-expanded') === 'true'`
            ),
        'mobile navigation menu'
    )
    assert.ok(
        await evaluate(
            `document.querySelector('.pill-nav__panel').getBoundingClientRect().width > 130`
        )
    )
    await tapMenu()
    await until(
        () => evaluate(`!document.querySelector('.pill-nav__panel')`),
        'mobile navigation to close'
    )
    assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth`), true)
    assert.ok(
        await evaluate(
            `document.querySelector('#setup').getBoundingClientRect().bottom <= document.querySelector('#telemetry').getBoundingClientRect().top`
        )
    )
    assert.equal(
        await evaluate(
            `document.querySelector('#paths').scrollWidth <= document.querySelector('#paths').clientWidth`
        ),
        true
    )
    await capture('phone-complete', true)
    await setViewport(320, 760)
    await evaluate(`document.querySelector('[name=mode][value=wifi]').click()`)
    await until(
        () => evaluate(`!document.querySelector('#wifi-fields').hidden`),
        'physical link controls'
    )
    await evaluate(
        `const second = document.querySelector('#second-link'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(second, 'wired'); second.dispatchEvent(new Event('change', { bubbles: true }));`
    )
    assert.ok(
        await evaluate(`document.querySelector('#start').textContent.includes('Wi-Fi + USB')`)
    )
    assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth`), true)
    await capture('phone-setup', true)
    assert.deepEqual(exceptions, [])
    console.log(
        `Verified browser interaction, visual layout at 1365/390/320 px, fixture download, telemetry, evidence and SHA-256. Evidence: ${evidence}`
    )
} finally {
    ws?.close()
    chrome.kill()
    dashboard.kill()
}
