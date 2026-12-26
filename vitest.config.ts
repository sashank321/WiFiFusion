import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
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
