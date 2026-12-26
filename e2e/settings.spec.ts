import { mkdir, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { toDisplayPath } from '../src/renderer/src/utils/format'
import { expect, test } from './fixtures'

/** The destination picker goes through native OS UI — stub it. */
async function stubNativeUi(
  wififusion: import('./fixtures').WiFiFusionApp,
  destination: string
): Promise<void> {
  await wififusion.evaluateMain(({ dialog }, dest) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [dest] })) as never
  }, destination)
}

/** A folder as the app shows it. Folders under the home folder are shortened to "~/..." (see
 * toDisplayPath), and on Windows the temp folder these tests run in is under home, so the full
 * path never appears there. What is saved is still the full path, which the tests below read
 * from app-settings.json where it matters. */
async function shown(
  wififusion: import('./fixtures').WiFiFusionApp,
  folder: string
): Promise<string> {
  const home = await wififusion.evaluateMain(({ app }) => app.getPath('home'), null)
  return toDisplayPath(folder, home)
}

test.describe('pinned default download location & settings preferences', () => {
  test('Settings dialog opens via status bar button and shortcut', async ({ wififusion }) => {
    const page = wififusion.page
    // Open via status bar button
    const settingsBtn = page.getByRole('button', { name: 'Settings', exact: true })
    await expect(settingsBtn).toBeVisible()
    await settingsBtn.click()
    const dialog = page.getByRole('dialog', { name: 'Settings' })
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toBeHidden()

    // Open via keyboard shortcut
    const isMac = await wififusion.evaluateMain(() => process.platform === 'darwin', null)
    await page.keyboard.press(isMac ? 'Meta+,' : 'Control+,')
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toBeHidden()
  })

  test('pinned default download directory persists across relaunches', async ({
    wififusion,
    dirs
  }) => {
    const customDir = join(dirs.dest, 'PinnedDownloads')
    await mkdir(customDir, { recursive: true })
    await stubNativeUi(wififusion, customDir)

    const page = wififusion.page
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Settings' })
    await expect(dialog).toBeVisible()

    // Under Default download folder section, click Change
    const defaultFolderSection = dialog.locator('section', { hasText: 'Default download folder' })
    await defaultFolderSection.getByRole('button', { name: 'Change' }).click()
    // Save
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(dialog).toBeHidden()

    // Verify New download defaults to pinned folder
    await wififusion.newDownload()
    const newDownloadDialog = page.getByRole('dialog', { name: 'New download' })
    await expect(newDownloadDialog.getByText(await shown(wififusion, customDir))).toBeVisible()
    await page.keyboard.press('Escape')

    // Relaunch app and verify setting persisted
    await wififusion.relaunch()
    const pageAfter = wififusion.page
    await pageAfter.getByRole('button', { name: 'Settings', exact: true }).click()
    const dialogAfter = pageAfter.getByRole('dialog', { name: 'Settings' })
    const sectionAfter = dialogAfter.locator('section', { hasText: 'Default download folder' })
    await expect(sectionAfter.getByText(await shown(wififusion, customDir))).toBeVisible()
    await dialogAfter.getByRole('button', { name: 'Cancel' }).click()
  })

  test('one-off folder changes in New Download do not overwrite pinned default', async ({
    wififusion,
    dirs,
    serve
  }) => {
    const pinnedDir = join(dirs.dest, 'PinnedDir')
    const oneOffDir = join(dirs.dest, 'OneOffDir')
    await mkdir(pinnedDir, { recursive: true })
    await mkdir(oneOffDir, { recursive: true })

    await wififusion.api.updateSettings({ defaultDestinationDir: pinnedDir })
    await wififusion.relaunch()
    await stubNativeUi(wififusion, oneOffDir)

    const origin = await serve({ size: 1024 })
    const link = await wififusion.newDownload()
    await link.fill(origin.url())

    const newDownloadDialog = wififusion.page.getByRole('dialog', { name: 'New download' })
    await expect(newDownloadDialog.getByText(await shown(wififusion, pinnedDir))).toBeVisible()

    // Change folder for this one download
    await newDownloadDialog.getByRole('button', { name: 'Change' }).click()
    await expect(newDownloadDialog.getByText(await shown(wififusion, oneOffDir))).toBeVisible()

    // Start download
    await newDownloadDialog.getByRole('button', { name: 'Download' }).click()
    await wififusion.waitForHttpStatus('completed')

    // Navigate back to downloads list
    await wififusion.page.getByRole('button', { name: 'Downloads' }).click()

    // Open New download again — it must still default to pinnedDir!
    await wififusion.newDownload()
    await expect(newDownloadDialog.getByText(await shown(wififusion, pinnedDir))).toBeVisible()
    await wififusion.page.keyboard.press('Escape')
  })

  test('changing default download directory updates the destination', async ({
    wififusion,
    dirs
  }) => {
    const customDir = join(dirs.dest, 'CustomDir')
    const secondDir = join(dirs.dest, 'SecondDir')
    await mkdir(customDir, { recursive: true })
    await mkdir(secondDir, { recursive: true })
    await wififusion.api.updateSettings({ defaultDestinationDir: customDir })
    await wififusion.relaunch()
    await stubNativeUi(wififusion, secondDir)

    const page = wififusion.page
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Settings' })
    const section = dialog.locator('section', { hasText: 'Default download folder' })
    await expect(section.getByText(await shown(wififusion, customDir))).toBeVisible()

    // Click Change
    await section.getByRole('button', { name: 'Change' }).click()
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(dialog).toBeHidden()

    // Verify settings updated on disk
    const saved = JSON.parse(await readFile(join(dirs.userData, 'app-settings.json'), 'utf8'))
    expect(saved.defaultDestinationDir).toBe(secondDir)
  })

  test('a missing pinned folder falls back safely and can be changed', async ({
    wififusion,
    dirs
  }) => {
    const missingDir = join(dirs.dest, 'unplugged')

    await wififusion.api.updateSettings({
      defaultDestinationDir: missingDir
    })
    await wififusion.relaunch()

    await wififusion.newDownload()
    const dialog = wififusion.page.getByRole('dialog', { name: 'New download' })
    const destinationRow = dialog.getByText('Save to', { exact: true }).locator('..')
    // Main rejects the missing pinned folder before the renderer sees it, so the dialog shows its
    // usable fallback and exposes Change.
    await expect(destinationRow).toBeVisible()
    await expect(destinationRow).not.toContainText(await shown(wififusion, missingDir))
    await expect(destinationRow.getByRole('button', { name: 'Change' })).toBeVisible()
    await wififusion.page.keyboard.press('Escape')

    // Verify Settings also indicates that the pinned folder is missing
    await wififusion.page.getByRole('button', { name: 'Settings', exact: true }).click()
    const settingsDialog = wififusion.page.getByRole('dialog', { name: 'Settings' })
    const section = settingsDialog.locator('section', { hasText: 'Default download folder' })
    await expect(section.getByText(/folder missing/i)).toBeVisible()
    await settingsDialog.getByRole('button', { name: 'Cancel' }).click()
  })

  test('pinned default folder can be unpinned with Reset to default', async ({
    wififusion,
    dirs
  }) => {
    const customDir = join(dirs.dest, 'PinnedToUnpin')
    await mkdir(customDir, { recursive: true })
    await wififusion.api.updateSettings({ defaultDestinationDir: customDir })
    await wififusion.relaunch()

    const page = wififusion.page
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Settings' })
    const section = dialog.locator('section', { hasText: 'Default download folder' })
    await expect(section.getByText(await shown(wififusion, customDir))).toBeVisible()

    // Click Reset to default
    const resetBtn = section.getByRole('button', { name: 'Reset to default' })
    await expect(resetBtn).toBeVisible()
    await resetBtn.click()

    // Button disappears and Save persists unpinned state
    await expect(resetBtn).toBeHidden()
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(dialog).toBeHidden()

    // Verify disk settings have cleared defaultDestinationDir
    const saved = JSON.parse(await readFile(join(dirs.userData, 'app-settings.json'), 'utf8'))
    expect(saved.defaultDestinationDir).toBeUndefined()
  })

  test('Settings shows the effective legacy download folder', async ({ wififusion, dirs }) => {
    const legacyDir = join(dirs.dest, 'LegacyDownloads')
    await mkdir(legacyDir, { recursive: true })
    await wififusion.api.updateSettings({ destinationDir: legacyDir })
    await wififusion.relaunch()

    await wififusion.page.getByRole('button', { name: 'Settings', exact: true }).click()
    const section = wififusion.page
      .getByRole('dialog', { name: 'Settings' })
      .locator('section', { hasText: 'Default download folder' })
    await expect(section.getByText(await shown(wififusion, legacyDir))).toBeVisible()
    await expect(section.getByText('(system default)')).toBeHidden()
    await wififusion.page.getByRole('button', { name: 'Cancel' }).click()
  })

  test('without pinned default, folder changes in New Download update remembered destination', async ({
    wififusion,
    dirs,
    serve
  }) => {
    const rememberedDir = join(dirs.dest, 'RememberedDir')
    await mkdir(rememberedDir, { recursive: true })
    await stubNativeUi(wififusion, rememberedDir)

    const origin = await serve({ size: 1024 })
    const link = await wififusion.newDownload()
    await link.fill(origin.url())

    const dialog = wififusion.page.getByRole('dialog', { name: 'New download' })
    await dialog.getByRole('button', { name: 'Change' }).click()
    await expect(dialog.getByText(await shown(wififusion, rememberedDir))).toBeVisible()
    await dialog.getByRole('button', { name: 'Download' }).click()
    await wififusion.waitForHttpStatus('completed')

    // Next new download without a pinned default should remember this directory
    await wififusion.page.getByRole('button', { name: 'Downloads' }).click()
    await wififusion.newDownload()
    const dialogNext = wififusion.page.getByRole('dialog', { name: 'New download' })
    await expect(dialogNext.getByText(await shown(wififusion, rememberedDir))).toBeVisible()
    await wififusion.page.keyboard.press('Escape')

    // Verify settings updated on disk
    const saved = JSON.parse(await readFile(join(dirs.userData, 'app-settings.json'), 'utf8'))
    expect(saved.destinationDir).toBe(rememberedDir)
    expect(saved.defaultDestinationDir).toBeUndefined()
  })

  test('resumed download continues saving to its original destination directory', async ({
    wififusion,
    dirs,
    serve
  }) => {
    const originalDir = join(dirs.dest, 'OriginalDest')
    const newDefaultDir = join(dirs.dest, 'NewDefaultDest')
    await mkdir(originalDir, { recursive: true })
    await mkdir(newDefaultDir, { recursive: true })

    await stubNativeUi(wififusion, originalDir)
    const origin = await serve({ size: 100 * 1024, bytesPerSecond: 20 * 1024 })
    const link = await wififusion.newDownload()
    await link.fill(origin.url())

    const dialog = wififusion.page.getByRole('dialog', { name: 'New download' })
    await dialog.getByRole('button', { name: 'Change' }).click()
    await expect(dialog.getByText(await shown(wififusion, originalDir))).toBeVisible()
    await dialog.getByRole('button', { name: 'Download' }).click()

    // Wait for the download to start and pause it
    const pauseBtn = wififusion.page.getByRole('button', { name: 'Pause' })
    await expect(pauseBtn).toBeVisible()
    await pauseBtn.click()
    await wififusion.waitForHttpStatus('paused')

    // Change default destination directory in Settings
    await wififusion.api.updateSettings({ defaultDestinationDir: newDefaultDir })
    await wififusion.relaunch()

    // Resume the download
    const resumeBtn = wififusion.page.getByRole('button', { name: 'Resume' })
    await expect(resumeBtn).toBeVisible()
    await resumeBtn.click()
    await wififusion.waitForHttpStatus('completed')

    // Verify completed file exists in originalDir, not newDefaultDir
    const originalFiles = await readdir(originalDir)
    expect(originalFiles.length).toBeGreaterThan(0)
    const newDefaultFiles = await readdir(newDefaultDir)
    expect(newDefaultFiles.length).toBe(0)

    // And verify subsequent new download defaults to newDefaultDir
    await wififusion.newDownload()
    const newDialog = wififusion.page.getByRole('dialog', { name: 'New download' })
    await expect(newDialog.getByText(await shown(wififusion, newDefaultDir))).toBeVisible()
    await wififusion.page.keyboard.press('Escape')
  })
})
