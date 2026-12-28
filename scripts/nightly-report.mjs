#!/usr/bin/env node
// Turns the nightly run's Playwright results into Markdown for its summary and issue.
//
//   node scripts/nightly-report.mjs results     reads results/results-<os>/{suite,left-out,chaos,repeated}.json
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const PARTS = [
  ['suite', 'Full suite'],
  [
    'left-out',
    'Torrents, Usenet, Telegram and the extension bridge, which normal builds leave out'
  ],
  ['chaos', 'Random sequences (reported only)'],
  ['repeated', 'Repeated tests (reported only)']
]

/** Every failed test's "file:line title", with how many of its repeats failed. */
function failures(suite, found = new Map()) {
  for (const child of suite.suites ?? []) failures(child, found)
  for (const spec of suite.specs ?? []) {
    const failed = spec.tests.filter((test) => test.status === 'unexpected').length
    if (!failed) continue
    const name = `${spec.file}:${spec.line} ${spec.title}`
    found.set(name, (found.get(name) ?? 0) + failed)
  }
  return found
}

const root = process.argv[2] ?? 'results'
const systems = existsSync(root) ? readdirSync(root).sort() : []
if (!systems.length) console.log('No test results were saved. The run stopped before the tests.')
for (const system of systems) {
  console.log(`## ${system.replace(/^results-/, '')}\n`)
  for (const [part, title] of PARTS) {
    const file = join(root, system, `${part}.json`)
    if (!existsSync(file)) {
      console.log(`**${title}:** no results, so it did not finish.\n`)
      continue
    }
    const report = JSON.parse(readFileSync(file, 'utf8'))
    const found = [...failures(report)]
    const { expected, skipped, unexpected } = report.stats
    console.log(`**${title}:** ${unexpected} failed, ${expected} passed, ${skipped} skipped\n`)
    for (const { message } of report.errors ?? [])
      console.log(`- Error: \`${(message ?? 'unknown').split('\n')[0].replaceAll('`', "'")}\``)
    for (const [name, count] of found)
      console.log(`- \`${name.replaceAll('`', "'")}\`${count > 1 ? ` (${count} times)` : ''}`)
    if (found.length || report.errors?.length) console.log('')
  }
}
