import { defineConfig, type ReporterDescription } from '@playwright/test'

const reporter: ReporterDescription[] = [['list']]
if (process.env.CI) reporter.push(['html', { open: 'never' }])
// The nightly run reads this to name the failing tests (scripts/nightly-report.mjs).
const resultsFile = process.env.WIFIANALYZER_E2E_RESULTS
if (resultsFile) reporter.push(['json', { outputFile: resultsFile }])

export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/global-setup.ts',
  timeout: 60_000,
  // Deliberately 0, including on CI: a download test that only passes on a retry has found a
  // race, and retrying would hide exactly what this suite exists to catch.
  retries: 0,
  fullyParallel: true,
  workers: process.env.CI ? 2 : 4,
  forbidOnly: !!process.env.CI,
  reporter
})
