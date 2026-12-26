import { describe, expect, test } from 'vitest'
import fc from 'fast-check'
import { advanceBlock, retractBlock, rewindBlocks } from '../../src/main/download/blockProgress'
import type { HttpBlockState } from '../../src/shared/types'

// K. What a block's byte counts mean when two attempts race for it. How range writes land in the
// one destination-side staging file is in e2e/stagingFile.spec.ts.

const LENGTH = 1000
const fresh = (): HttpBlockState => ({
  kind: 'http',
  index: 0,
  rangeStart: 0,
  rangeEnd: LENGTH - 1,
  status: 'downloading',
  bytesDownloaded: 0,
  bytesByInterface: {}
})
const attributed = (block: HttpBlockState): number =>
  Object.values(block.bytesByInterface).reduce((sum, bytes) => sum + bytes, 0)

describe('block progress', () => {
  test('two attempts racing count only the ground the furthest one covers', () => {
    const block = fresh()
    expect(advanceBlock(block, 'a', 300)).toBe(300)
    expect(advanceBlock(block, 'b', 200)).toBe(0) // behind: nothing new
    expect(advanceBlock(block, 'b', 500)).toBe(200) // only what goes past a
    expect(block.bytesDownloaded).toBe(500)
    expect(block.bytesByInterface).toEqual({ a: 300, b: 200 })
  })

  test('the frontier never passes the block’s end', () => {
    const block = fresh()
    advanceBlock(block, 'a', LENGTH + 500)
    expect(block.bytesDownloaded).toBe(LENGTH)
  })

  test('retracting takes the bytes off the network they came from first', () => {
    const block = fresh()
    advanceBlock(block, 'a', 300)
    advanceBlock(block, 'b', 500)
    expect(retractBlock(block, 300, 'b')).toBe(200)
    expect(block.bytesByInterface).toEqual({ a: 300 })
  })

  test('however attempts advance and retract, attribution adds up to the frontier', () => {
    const step = fc.oneof(
      fc.record({
        op: fc.constant('advance' as const),
        network: fc.constantFrom('a', 'b', 'c'),
        position: fc.integer({ min: 0, max: LENGTH + 200 })
      }),
      fc.record({
        op: fc.constant('retract' as const),
        network: fc.constantFrom('a', 'b', 'c'),
        position: fc.integer({ min: 0, max: LENGTH })
      })
    )
    fc.assert(
      fc.property(fc.array(step, { maxLength: 40 }), (steps) => {
        const block = fresh()
        for (const { op, network, position } of steps) {
          if (op === 'advance') advanceBlock(block, network, position)
          else retractBlock(block, position, network)
          expect(attributed(block)).toBe(block.bytesDownloaded)
          expect(block.bytesDownloaded).toBeGreaterThanOrEqual(0)
          expect(block.bytesDownloaded).toBeLessThanOrEqual(LENGTH)
        }
      })
    )
  })

  test('rewindBlocks resets partial blocks and the last N completed blocks', () => {
    const blocks: HttpBlockState[] = Array.from({ length: 6 }, (_, index): HttpBlockState => ({
      kind: 'http',
      index,
      rangeStart: index * LENGTH,
      rangeEnd: (index + 1) * LENGTH - 1,
      status: index < 3 ? 'completed' : index === 3 ? 'downloading' : 'pending',
      interfaceId: index < 4 ? 'a' : undefined,
      bytesDownloaded: index < 3 ? LENGTH : index === 3 ? 400 : 0,
      bytesByInterface: index < 3 ? { a: LENGTH } : index === 3 ? { a: 400 } : {}
    }))

    expect(rewindBlocks(blocks, 2)).toBe(3)
    expect(blocks[0]).toMatchObject({
      status: 'completed',
      bytesDownloaded: LENGTH,
      bytesByInterface: { a: LENGTH },
      interfaceId: 'a'
    })
    for (const i of [1, 2, 3]) {
      expect(blocks[i]).toMatchObject({
        status: 'pending',
        bytesDownloaded: 0,
        bytesByInterface: {},
        interfaceId: undefined
      })
    }
    expect(blocks[4].status).toBe('pending')

    // Edge cases: N = 0 only clears partials; N > completed count clears all remaining completed.
    expect(rewindBlocks(blocks, 0)).toBe(0)
    expect(rewindBlocks(blocks, 10)).toBe(1)
    expect(blocks[0].status).toBe('pending')
  })
})
