import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  // Everything on, so what normal builds leave out stays tested too.
  define: {
    __WIFIFUSION_EXTENSION__: 'true',
    __WIFIFUSION_TORRENTS__: 'true',
    __WIFIFUSION_TELEGRAM__: 'true',
    __WIFIFUSION_USENET__: 'true'
  },
  resolve: {
    alias: {
      '@renderer': resolve('src/renderer/src'),
      '@shared': resolve('src/shared')
    }
  },
  test: {
    include: ['test/unit/**/*.spec.ts'],
    environment: 'node',
    // Processes, not threads: downloadSchedule.spec.ts changes process.env.TZ, which a worker
    // thread ignores.
    pool: 'forks',
    // The biggest property tests take most of a second, so leave room for a slow machine.
    testTimeout: 20_000
  }
})
