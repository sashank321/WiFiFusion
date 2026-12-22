import type { HttpProbeResult, StartHttpDownloadRequest } from '@shared/types'

export function httpDownloadRequest(
  probe: HttpProbeResult,
  destinationDir: string,
  interfaceIds: string[],
  suggestedFileName = probe.suggestedFileName,
  streamsPerNetwork?: number
): StartHttpDownloadRequest {
  const supportsRanges = probe.supportsRanges && probe.totalBytes !== null
  return {
    kind: 'http',
    url: probe.finalUrl,
    requestedUrl: probe.requestedUrl,
    destinationDir,
    suggestedFileName,
    totalBytes: probe.totalBytes ?? 0,
    supportsRanges,
    interfaceIds: supportsRanges ? interfaceIds : interfaceIds.slice(0, 1),
    etag: probe.etag,
    lastModified: probe.lastModified,
    streamsPerNetwork
  }
}
