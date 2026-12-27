import { existsSync, renameSync } from 'node:fs'
import { join } from 'node:path'

/** Where settings and unfinished downloads live. The app was called WiFiAnalyzer before; its folder
 * is moved over once. If it can't be moved, it stays in use, so nothing seems to have vanished. */
export function profileDir(appData: string): string {
  const current = join(appData, 'WiFiFusion')
  const former = join(appData, 'WiFiAnalyzer')
  if (existsSync(current) || !existsSync(former)) return current
  try {
    renameSync(former, current)
    return current
  } catch {
    return former
  }
}
