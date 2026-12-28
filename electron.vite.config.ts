import { resolve } from 'path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Torrent, Usenet and Telegram downloads and the browser extension's bridge are left out unless
// WIFIFUSION_TORRENTS=1, WIFIFUSION_USENET=1, WIFIFUSION_TELEGRAM=1 or WIFIFUSION_EXTENSION=1 is set
// when building. Off, the build drops their code.
// Their packages are devDependencies, so a packaged app doesn't have those either.
const buildFlags = {
  __WIFIFUSION_EXTENSION__: JSON.stringify(process.env.WIFIFUSION_EXTENSION === '1'),
  __WIFIFUSION_TORRENTS__: JSON.stringify(process.env.WIFIFUSION_TORRENTS === '1'),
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
    build: {
      sourcemap: 'hidden',
      // The torrent engine's packages are loaded from node_modules, as dependencies are: they can't
      // be bundled into main. A packaged app with torrents needs them back in dependencies.
      externalizeDeps: { include: ['webtorrent', 'bittorrent-peerid', 'fs-chunk-store', 'bencode'] }
    },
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
