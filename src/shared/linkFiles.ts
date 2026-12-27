// The files on this computer that WiFiFusion can download from, and the links that work like them.
// Functions, as tests load this without a build to fill the flags in.

/** Their extensions, without the dot. Empty in a normal build. */
export function linkFileKinds(): ('torrent' | 'nzb')[] {
  const kinds: ('torrent' | 'nzb')[] = []
  if (__WIFIFUSION_TORRENTS__) kinds.push('torrent')
  if (__WIFIFUSION_USENET__) kinds.push('nzb')
  return kinds
}

export function isLinkFile(name: string): boolean {
  return linkFileKinds().some((kind) => name.toLowerCase().endsWith(`.${kind}`))
}

export function isMagnet(link: string): boolean {
  return __WIFIFUSION_TORRENTS__ && /^magnet:\?/i.test(link)
}
