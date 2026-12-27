/* eslint-disable @typescript-eslint/no-empty-function -- it never connects, so there is nothing to
   stop, wake or time. */
import type { Transfer, TransferHost } from '../transfer'
import { USENET_OFF } from './usenetServer'

/** Stands in for NzbTransfer in a build without Usenet. An NZB download saved by a build that had
 * it stays in the list, and fails with this when resumed, keeping what it already has. */
export class UsenetOffTransfer implements Transfer {
  constructor(
    private readonly runtime: { stop: AbortController },
    private readonly host: TransferHost
  ) {}

  reconcile(): void {
    // Not from inside the manager's own reconcile, as NzbTransfer doesn't either.
    const { signal } = this.runtime.stop
    queueMicrotask(() => {
      if (!signal.aborted) this.host.failDownload(USENET_OFF)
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
