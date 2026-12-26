import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DEFAULT_DOWNLOAD_SCHEDULE } from '../src/shared/downloadSchedule'
import { BLOCK, expect, test, type WiFiAnalyzerApp } from './fixtures'
import { named, Swarm, torrentFileOnDisk } from './torrentSwarm'
import { seededBytes, sha256, type Origin } from './origin'

const schedule = { ...DEFAULT_DOWNLOAD_SCHEDULE, enabled: true }
const at = (day: number, hour: number): number => new Date(2000, 0, day, hour).getTime()

async function clock(wifianalyzer: WiFiAnalyzerApp, now: number, wake = true): Promise<void> {
  await wifianalyzer.evaluateMain(
    ({ powerMonitor }, value) => {
      Date.now = () => value.now
      if (value.wake) powerMonitor.emit('resume')
    },
    { now, wake }
  )
}

test('scheduled queue holds new downloads and manual resumes; manually paused downloads stay paused @smoke', async ({
  wifianalyzer,
  serve
}) => {
  await clock(wifianalyzer, at(1, 8))
  await wifianalyzer.api.updateSettings({ downloadSchedule: schedule, downloadsAtOnce: 1 })
  const origin = await serve({ size: 24 * BLOCK })
  const first = await wifianalyzer.start(origin.url('/first'), origin.sha256)
  const second = await wifianalyzer.start(origin.url('/second'), origin.sha256)
  expect((await wifianalyzer.byId(first))?.status).toBe('queued')
  expect((await wifianalyzer.byId(second))?.bytesDownloaded).toBe(0)
  await wifianalyzer.api.pauseDownload(first)
  await wifianalyzer.api.resumeDownload(first)
  await expect.poll(async () => (await wifianalyzer.byId(first))?.status).toBe('queued')
  await wifianalyzer.api.pauseDownload(first)
  await clock(wifianalyzer, at(2, 0))
  await expect.poll(async () => (await wifianalyzer.byId(second))?.status).toBe('completed')
  expect((await wifianalyzer.byId(first))?.status).toBe('paused')
  await wifianalyzer.api.resumeDownload(first)
  await expect.poll(async () => (await wifianalyzer.byId(first))?.status).toBe('completed')
})

test('the clock cutoff stops active HTTP transfers, preserves progress, and blocks queue draining', async ({
  wifianalyzer,
  serve
}) => {
  await clock(wifianalyzer, at(1, 0))
  await wifianalyzer.api.updateSettings({ downloadSchedule: schedule, downloadsAtOnce: 1 })
  const origin = await serve({ size: 24 * BLOCK })
  const held = origin.hold(4 * BLOCK)
  const id = await wifianalyzer.start(origin.url(), origin.sha256)
  await held
  const next = await wifianalyzer.start(origin.url('/next'), origin.sha256)
  // No wake event: the main-process timer must enforce the cutoff itself.
  await clock(wifianalyzer, at(1, 7), false)
  await expect.poll(async () => (await wifianalyzer.byId(id))?.status).toBe('queued')
  const stopped = await wifianalyzer.byId(id)
  expect(stopped?.bytesDownloaded).toBeGreaterThan(0)
  expect(stopped?.speedBytesPerSec).toBe(0)
  expect((await wifianalyzer.byId(next))?.bytesDownloaded).toBe(0)
  origin.release()
  await clock(wifianalyzer, at(2, 0))
  await expect.poll(async () => (await wifianalyzer.byId(id))?.status).toBe('completed')
  await expect.poll(async () => (await wifianalyzer.byId(next))?.status).toBe('completed')
})

test('scheduled intent survives restart, while expiration stays blocked until disabled', async ({
  wifianalyzer,
  serve
}) => {
  await clock(wifianalyzer, at(1, 8))
  await wifianalyzer.api.updateSettings({
    downloadSchedule: { ...schedule, endDate: '2000-01-02' }
  })
  const origin = await serve({ size: 16 * BLOCK })
  const id = await wifianalyzer.start(origin.url(), origin.sha256)
  await wifianalyzer.relaunch()
  expect((await wifianalyzer.byId(id))?.status).toBe('queued')
  expect((await wifianalyzer.byId(id))?.bytesDownloaded).toBe(0)
  await wifianalyzer.api.updateSettings({ downloadSchedule: { ...schedule, enabled: false } })
  await expect.poll(async () => (await wifianalyzer.byId(id))?.status).toBe('completed')
})

test('a restart inside the window continues scheduled work', async ({ wifianalyzer, serve }) => {
  const minute = new Date().getHours() * 60 + new Date().getMinutes()
  const open = { ...schedule, startMinute: (minute + 1420) % 1440, endMinute: (minute + 20) % 1440 }
  await wifianalyzer.api.updateSettings({ downloadSchedule: open })
  const origin = await serve({ size: 24 * BLOCK })
  const held = origin.hold(4 * BLOCK)
  const id = await wifianalyzer.start(origin.url(), origin.sha256)
  await held
  await wifianalyzer.quit()
  origin.release()
  await wifianalyzer.launch()
  await expect.poll(async () => (await wifianalyzer.byId(id))?.status).toBe('completed')
})

test('the cutoff stops torrent peers and uploads; reopening finishes the same file', async ({
  wifianalyzer
}) => {
  const swarm = await new Swarm().start()
  try {
    await clock(wifianalyzer, at(1, 0))
    await wifianalyzer.api.updateSettings({ downloadSchedule: schedule, speedLimit: 128 * 1024 })
    const data = seededBytes(2 * 1024 * 1024, 32)
    const torrent = await swarm.seed([named(data, 'scheduled.bin')], { pieceLength: 64 * 1024 })
    const id = await wifianalyzer.start(await torrentFileOnDisk(torrent), sha256(data))
    await wifianalyzer.waitUntil((state) => state.bytesDownloaded > 0)
    await clock(wifianalyzer, at(1, 7))
    await expect.poll(async () => (await wifianalyzer.byId(id))?.status).toBe('queued')
    // Saving a closed window waits for the client to finish closing.
    await wifianalyzer.api.updateSettings({ downloadSchedule: schedule })
    const stopped = await wifianalyzer.byId(id)
    expect(stopped?.speedBytesPerSec).toBe(0)
    if (stopped?.kind === 'torrent') expect(stopped.uploadSpeedBytesPerSec).toBe(0)
    await clock(wifianalyzer, at(2, 0))
    await wifianalyzer.api.updateSettings({ speedLimit: undefined })
    await expect
      .poll(async () => (await wifianalyzer.byId(id))?.status, { timeout: 30_000 })
      .toBe('completed')
  } finally {
    await swarm.stop()
  }
})

/** Three downloads waiting for the schedule, one at a time, reordered by `reorder`; each origin
 * stops just past its start, so the one started first is the one that gets there. */
async function queueWhileClosed(
  wifianalyzer: WiFiAnalyzerApp,
  serve: (options: { size: number }) => Promise<Origin>,
  reorder: (ids: string[]) => Promise<void>
): Promise<{ origins: Origin[]; ids: string[]; firstToStart: () => Promise<number> }> {
  await wifianalyzer.api.updateSettings({ downloadsAtOnce: 1 })
  const origins = await Promise.all([0, 1, 2].map(() => serve({ size: 16 * BLOCK })))
  const ids: string[] = []
  for (const origin of origins) ids.push(await wifianalyzer.start(origin.url(), origin.sha256))
  for (const id of ids) expect((await wifianalyzer.byId(id))?.status).toBe('queued')
  await reorder(ids)
  const firstToStart = (): Promise<number> =>
    Promise.race(origins.map((origin, index) => origin.hold(4 * BLOCK).then(() => index)))
  return { origins, ids, firstToStart }
}

test('Start next while the schedule is closed starts that download first when it opens', async ({
  wifianalyzer,
  serve
}) => {
  await clock(wifianalyzer, at(1, 8))
  await wifianalyzer.api.updateSettings({ downloadSchedule: schedule })
  const { origins, ids, firstToStart } = await queueWhileClosed(wifianalyzer, serve, (ids) =>
    wifianalyzer.api.startNext(ids[2])
  )
  const started = firstToStart()
  await clock(wifianalyzer, at(2, 0))
  expect(await started).toBe(2)
  for (const origin of origins) origin.release()
  for (const id of ids)
    await expect.poll(async () => (await wifianalyzer.byId(id))?.status).toBe('completed')
})

test('the order Start next gives a scheduled queue survives a crash and restart', async ({
  wifianalyzer,
  serve
}) => {
  await clock(wifianalyzer, at(1, 8))
  await wifianalyzer.api.updateSettings({
    downloadSchedule: { ...schedule, endDate: '2000-01-02' }
  })
  const { origins, ids, firstToStart } = await queueWhileClosed(wifianalyzer, serve, (ids) =>
    wifianalyzer.api.startNext(ids[2])
  )
  // Killed, not quit: the new order is saved when it's given, not only when WiFiAnalyzer quits.
  await wifianalyzer.kill()
  await wifianalyzer.launch()
  for (const id of ids) expect((await wifianalyzer.byId(id))?.status).toBe('queued')
  const started = firstToStart()
  await wifianalyzer.api.updateSettings({ downloadSchedule: { ...schedule, enabled: false } })
  expect(await started).toBe(2)
  for (const origin of origins) origin.release()
  for (const id of ids)
    await expect.poll(async () => (await wifianalyzer.byId(id))?.status).toBe('completed')
})

test('the order Move down gives a scheduled queue survives a crash and restart', async ({
  wifianalyzer,
  serve
}) => {
  await clock(wifianalyzer, at(1, 8))
  await wifianalyzer.api.updateSettings({
    downloadSchedule: { ...schedule, endDate: '2000-01-02' }
  })
  // The first moves down a place, so the second starts first.
  const { origins, ids, firstToStart } = await queueWhileClosed(wifianalyzer, serve, (ids) =>
    wifianalyzer.api.moveInQueue(ids[0], 1)
  )
  await wifianalyzer.kill()
  await wifianalyzer.launch()
  for (const id of ids) expect((await wifianalyzer.byId(id))?.status).toBe('queued')
  const started = firstToStart()
  await wifianalyzer.api.updateSettings({ downloadSchedule: { ...schedule, enabled: false } })
  expect(await started).toBe(1)
  for (const origin of origins) origin.release()
  for (const id of ids)
    await expect.poll(async () => (await wifianalyzer.byId(id))?.status).toBe('completed')
})

async function openSchedule(wifianalyzer: WiFiAnalyzerApp): Promise<void> {
  await wifianalyzer.page.getByRole('button', { name: /^\d+ networks?/ }).click()
  await wifianalyzer.page.getByRole('button', { name: 'Speed & data limits', exact: true }).click()
  await wifianalyzer.page
    .getByRole('region', { name: 'Download schedule' })
    .scrollIntoViewIfNeeded()
}

async function chooseTime(
  wifianalyzer: WiFiAnalyzerApp,
  label: string,
  time: string
): Promise<void> {
  const [hour, minute] = time.split(':')
  for (const [part, value] of [
    ['hour', hour],
    ['minute', minute]
  ]) {
    await wifianalyzer.page
      .getByRole('spinbutton', { name: `${label} ${part}`, exact: true })
      .fill(value)
  }
}

test('schedule dialog saves, cancels edits, validates times, and restores settings', async ({
  wifianalyzer
}, testInfo) => {
  const page = wifianalyzer.page
  const indicator = page.getByRole('button', { name: 'Download schedule enabled', exact: true })
  await expect(indicator).toBeHidden()
  await openSchedule(wifianalyzer)
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await expect(dialog.getByRole('group', { name: 'Start at', exact: true })).toBeHidden()
  await dialog.getByRole('switch', { name: 'Enable download schedule' }).check()
  await chooseTime(wifianalyzer, 'Start at', '00:00')
  await chooseTime(wifianalyzer, 'Stop at', '00:00')
  await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
  await chooseTime(wifianalyzer, 'Stop at', '07:00')
  await expect(dialog.locator('input[type="date"], input[type="time"]')).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Mon', exact: true }).click()
  await expect(dialog.getByRole('button', { name: 'Mon', exact: true })).toHaveAttribute(
    'aria-pressed',
    'false'
  )
  await chooseTime(wifianalyzer, 'Stop at', '07:13')
  await chooseTime(wifianalyzer, 'Stop at', '07:00')
  await dialog.getByRole('button', { name: 'End date', exact: true }).click()
  const calendar = page.getByRole('dialog', { name: 'Choose end date' })
  await calendar.getByRole('button', { name: 'Go to the next month' }).click()
  await page.screenshot({ path: '/tmp/wifianalyzer-schedule-calendar.png' })
  // Choose a day in the displayed month, excluding the adjacent months' trailing dates.
  await calendar
    .locator('[data-slot="calendar"] td:not([data-outside]) button')
    .filter({ hasText: /^15$/ })
    .click()
  const endDateLabel = await dialog
    .getByRole('button', { name: 'End date', exact: true })
    .innerText()
  await testInfo.attach('schedule-dialog.png', {
    body: await page.screenshot({ path: '/tmp/wifianalyzer-schedule-dialog.png' }),
    contentType: 'image/png'
  })
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(indicator).toBeVisible()
  await page.screenshot({ path: '/tmp/wifianalyzer-schedule-toolbar.png' })
  await indicator.click()
  await expect(dialog.getByRole('switch', { name: 'Enable download schedule' })).toBeFocused()
  await expect(dialog.getByRole('region', { name: 'Download schedule' })).toBeInViewport()
  await expect(dialog.getByRole('button', { name: 'End date', exact: true })).toBeInViewport({
    ratio: 1
  })
  await chooseTime(wifianalyzer, 'Stop at', '09:00')
  await dialog.getByRole('navigation').getByRole('button').nth(1).click()
  await dialog.getByRole('button', { name: /^All downloads/ }).click()
  await expect(dialog.getByRole('spinbutton', { name: 'Stop at hour', exact: true })).toHaveValue(
    '09'
  )
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await wifianalyzer.relaunch()
  await openSchedule(wifianalyzer)
  const restored = wifianalyzer.page.getByRole('dialog', { name: 'Settings' })
  await expect(restored.getByRole('switch', { name: 'Enable download schedule' })).toBeChecked()
  await expect(restored.getByRole('spinbutton', { name: 'Stop at hour', exact: true })).toHaveValue(
    '07'
  )
  await expect(restored.getByRole('button', { name: 'End date', exact: true })).toHaveText(
    endDateLabel
  )
  await expect(restored.getByRole('button', { name: 'Mon', exact: true })).toHaveAttribute(
    'aria-pressed',
    'false'
  )
  await restored.getByRole('button', { name: 'End date', exact: true }).click()
  await wifianalyzer.page.getByRole('button', { name: 'Clear', exact: true }).click()
  await expect(restored.getByRole('button', { name: 'End date', exact: true })).toHaveText(
    'No end date'
  )
  await restored.getByRole('switch', { name: 'Enable download schedule' }).uncheck()
  await restored.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(
    wifianalyzer.page.getByRole('button', { name: 'Download schedule enabled', exact: true })
  ).toBeHidden()
})

test('an overnight schedule remains usable at the minimum window size', async ({
  wifianalyzer
}) => {
  await wifianalyzer.evaluateMain(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]
    window.setSize(720, 620)
  }, null)
  await wifianalyzer.page.emulateMedia({ colorScheme: 'dark' })
  await openSchedule(wifianalyzer)
  const dialog = wifianalyzer.page.getByRole('dialog', { name: 'Settings' })
  await dialog.getByRole('switch', { name: 'Enable download schedule' }).check()
  await chooseTime(wifianalyzer, 'Start at', '22:00')
  const minute = dialog.getByRole('spinbutton', { name: 'Start at minute', exact: true })
  const hour = dialog.getByRole('spinbutton', { name: 'Start at hour', exact: true })
  await minute.focus()
  await wifianalyzer.page.keyboard.press('ArrowDown')
  await expect(minute).toHaveValue('59')
  await expect(minute).toHaveAttribute('aria-valuenow', '59')
  await wifianalyzer.page.keyboard.press('ArrowUp')
  await expect(minute).toHaveValue('00')
  await wifianalyzer.page.keyboard.press('ArrowLeft')
  await expect(hour).toBeFocused()
  await wifianalyzer.page.keyboard.press('End')
  await expect(hour).toHaveValue('23')
  await wifianalyzer.page.keyboard.press('ArrowUp')
  await expect(hour).toHaveValue('00')
  await hour.evaluate((input) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', '21:37')
    input.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true })
    )
  })
  await expect(hour).toHaveValue('21')
  await expect(minute).toHaveValue('37')
  await hour.focus()
  await wifianalyzer.page.keyboard.press('ControlOrMeta+A')
  await hour.pressSequentially('22')
  await expect(minute).toBeFocused()
  await minute.fill('00')
  await minute.fill('75')
  await expect(minute).toHaveValue('00')
  await wifianalyzer.page.screenshot({ path: '/tmp/wifianalyzer-schedule-time-dark.png' })
  await expect(dialog.getByText('Next day', { exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: 'Save', exact: true }).scrollIntoViewIfNeeded()
  await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeInViewport({
    ratio: 1
  })
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog).toBeHidden()
})

test('main refuses invalid schedule changes without clearing the existing window', async ({
  wifianalyzer,
  serve
}) => {
  await clock(wifianalyzer, at(1, 8))
  await wifianalyzer.api.updateSettings({ downloadSchedule: schedule })
  await expect(
    wifianalyzer.api.updateSettings({ downloadSchedule: { ...schedule, days: [] } })
  ).rejects.toThrow()
  const origin = await serve({ size: 8 * BLOCK })
  const id = await wifianalyzer.start(origin.url(), origin.sha256)
  expect((await wifianalyzer.byId(id))?.status).toBe('queued')
  await wifianalyzer.api.updateSettings({ downloadSchedule: { ...schedule, enabled: false } })
  await expect.poll(async () => (await wifianalyzer.byId(id))?.status).toBe('completed')
})

test('quitting during the cutoff saves progress and leaves the restored queue stopped', async ({
  wifianalyzer,
  serve
}) => {
  await clock(wifianalyzer, at(1, 0))
  await wifianalyzer.api.updateSettings({
    downloadSchedule: { ...schedule, endDate: '2000-01-02' }
  })
  const origin = await serve({ size: 24 * BLOCK })
  const held = origin.hold(4 * BLOCK)
  const id = await wifianalyzer.start(origin.url(), origin.sha256)
  await held
  await clock(wifianalyzer, at(1, 7))
  await wifianalyzer.quit()
  origin.release()
  await wifianalyzer.launch()
  const restored = await wifianalyzer.byId(id)
  expect(restored?.status).toBe('queued')
  expect(restored?.bytesDownloaded).toBeGreaterThan(0)
  await wifianalyzer.api.updateSettings({ downloadSchedule: { ...schedule, enabled: false } })
  await expect.poll(async () => (await wifianalyzer.byId(id))?.status).toBe('completed')
})

test('enabling a closed window adopts active work; a manual pause survives its cutoff and restart', async ({
  wifianalyzer,
  serve
}) => {
  const origin = await serve({ size: 24 * BLOCK })
  const held = origin.hold(4 * BLOCK)
  await wifianalyzer.api.updateSettings({ downloadsAtOnce: 1 })
  const active = await wifianalyzer.start(origin.url('/active'), origin.sha256)
  await held
  const waiting = await wifianalyzer.start(origin.url('/waiting'), origin.sha256)
  await clock(wifianalyzer, at(1, 8))
  await wifianalyzer.api.updateSettings({ downloadSchedule: schedule })
  const stopped = await wifianalyzer.byId(active)
  expect(stopped?.status).toBe('queued')
  expect(stopped?.scheduled).toBe(true)
  expect((await wifianalyzer.byId(waiting))?.scheduled).toBe(true)
  await wifianalyzer.api.pauseDownload(active)
  await wifianalyzer.quit()
  origin.release()
  await wifianalyzer.launch()
  expect((await wifianalyzer.byId(active))?.status).toBe('paused')
  // Whichever local time the app restarted in, the scheduled entry can run when disabled.
  await wifianalyzer.api.updateSettings({ downloadSchedule: { ...schedule, enabled: false } })
  await expect.poll(async () => (await wifianalyzer.byId(waiting))?.status).toBe('completed')
  expect((await wifianalyzer.byId(active))?.status).toBe('paused')
  await wifianalyzer.api.resumeDownload(active)
  await expect.poll(async () => (await wifianalyzer.byId(active))?.status).toBe('completed')
})

test('a malformed saved schedule blocks transfers and can be disabled from settings', async ({
  wifianalyzer,
  serve,
  dirs
}) => {
  await clock(wifianalyzer, at(1, 8))
  await wifianalyzer.api.updateSettings({ downloadSchedule: schedule })
  const origin = await serve({ size: 8 * BLOCK })
  const id = await wifianalyzer.start(origin.url(), origin.sha256)
  await wifianalyzer.quit()
  await writeFile(
    join(dirs.userData, 'app-settings.json'),
    JSON.stringify({
      downloadSchedule: { ...schedule, days: [] }
    })
  )
  await wifianalyzer.launch()
  expect((await wifianalyzer.byId(id))?.status).toBe('queued')
  expect((await wifianalyzer.byId(id))?.bytesDownloaded).toBe(0)
  await openSchedule(wifianalyzer)
  const dialog = wifianalyzer.page.getByRole('dialog', { name: 'Settings' })
  await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
  await dialog.getByRole('switch', { name: 'Enable download schedule' }).uncheck()
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect.poll(async () => (await wifianalyzer.byId(id))?.status).toBe('completed')
})
