/* eslint-disable @typescript-eslint/no-empty-function -- it never connects, so there is nothing to
   stop, wake or time. */
import type { Transfer, TransferHost } from './transfer'

export const TORRENTS_OFF = 'This version of WiFiFusion can’t download torrents.'

/** Stands in for the transfer of a kind this build leaves out (see shared/buildFlags.d.ts). A
 * download saved by a build that had it stays in the list, and fails with `reason` when resumed,
 * keeping what it already has. */
export class OffTransfer implements Transfer {
  constructor(
    private readonly runtime: { stop: AbortController },
    private readonly host: TransferHost,
    private readonly reason: string
  ) {}

  reconcile(): void {
    // Not from inside the manager's own reconcile, as the real ones don't either.
    const { signal } = this.runtime.stop
    queueMicrotask(() => {
      if (!signal.aborted) this.host.failDownload(this.reason)
    })
  }

  running(): Iterable<Promise<void>> {
    return []
  }

  tick(): void {}
  abort(): void {}
  reset(): void {}
  wake(): void {}
  systemResumed(): void {}
}
