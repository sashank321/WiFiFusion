import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { profileDir } from '../../src/main/profileDir'

describe('settings folder after the rename', () => {
  let appData: string
  const settings = (name: string): string => join(appData, name, 'app-settings.json')
  const save = async (name: string): Promise<void> => {
    await mkdir(join(appData, name))
    await writeFile(settings(name), name)
  }
  beforeEach(async () => {
    appData = await mkdtemp(join(tmpdir(), 'wififusion-profile-'))
  })
  afterEach(() => rm(appData, { recursive: true }))

  test('a new install uses the new name', () => {
    expect(profileDir(appData)).toBe(join(appData, 'WiFiFusion'))
  })

  test('the former folder is moved over with its settings', async () => {
    await save('WiFiAnalyzer')
    expect(profileDir(appData)).toBe(join(appData, 'WiFiFusion'))
    expect(await readFile(settings('WiFiFusion'), 'utf8')).toBe('WiFiAnalyzer')
    expect(existsSync(join(appData, 'WiFiAnalyzer'))).toBe(false)
  })

  test('settings already under the new name are never replaced', async () => {
    await save('WiFiAnalyzer')
    await save('WiFiFusion')
    expect(profileDir(appData)).toBe(join(appData, 'WiFiFusion'))
    expect(await readFile(settings('WiFiFusion'), 'utf8')).toBe('WiFiFusion')
    expect(await readFile(settings('WiFiAnalyzer'), 'utf8')).toBe('WiFiAnalyzer')
  })
})
