import { testKnobs } from '../testKnobs'
import type { TelegramServiceApi } from './service'

/** The Telegram service, or null in a normal build, which leaves Telegram out: neither its code
 * nor its packages ship. The imports are dynamic so the build can drop them (see
 * electron.vite.config.ts). */
export async function createTelegram(): Promise<TelegramServiceApi | null> {
  if (__WIFIFUSION_TELEGRAM__) {
    if (testKnobs.telegramFake) return new (await import('./fake')).FakeTelegramService()
    return new (await import('./service')).TelegramService()
  }
  return null
}
