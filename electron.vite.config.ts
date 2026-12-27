import { resolve } from 'path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Telegram and Usenet downloads are left out unless WIFIFUSION_TELEGRAM=1 or WIFIFUSION_USENET=1 is
// set when building. Off, the build drops their code. Telegram's packages are devDependencies, so a
// packaged app doesn't have those either.
const buildFlags = {
  __WIFIFUSION_TELEGRAM__: JSON.stringify(process.env.WIFIFUSION_TELEGRAM === '1'),
  __WIFIFUSION_USENET__: JSON.stringify(process.env.WIFIFUSION_USENET === '1')
}

// Telegram API credentials bundled into release builds (see src/main/telegram/service.ts):
// whoever cuts a release sets TELEGRAM_API_ID/HASH (CI secrets), so users sign in with just
// their phone. Unset in dev builds — the app then asks for the user's own credentials.
const telegramDefine = {
  __WIFIFUSION_TG_API_ID__: JSON.stringify(
    process.env.TELEGRAM_API_ID ? Number(process.env.TELEGRAM_API_ID) : undefined
  ),
  __WIFIFUSION_TG_API_HASH__: JSON.stringify(process.env.TELEGRAM_API_HASH || undefined)
}

export default defineConfig({
  main: {
    resolve: {
      alias: {
        '@shared': resolve('src/shared')
      }
    },
    build: { sourcemap: 'hidden' },
    define: {
      ...buildFlags,
      ...telegramDefine,
      __WIFIFUSION_SENTRY_DSN__: JSON.stringify(process.env.SENTRY_DSN || '')
    }
  },
  preload: {
    build: { sourcemap: 'hidden', externalizeDeps: { exclude: ['@sentry/electron'] } },
    resolve: {
      alias: {
        '@shared': resolve('src/shared')
      }
    }
  },
  renderer: {
    build: { sourcemap: 'hidden' },
    define: buildFlags,
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src'),
        '@shared': resolve('src/shared')
      }
    },
    plugins: [react(), tailwindcss()]
  }
})
