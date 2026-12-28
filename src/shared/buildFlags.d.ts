// Parts of the app that normal builds leave out. Each is off unless its variable was set to 1 when
// building (electron.vite.config.ts → define).

/** The local bridge that the browser extension talks to: WIFIFUSION_EXTENSION. */
declare const __WIFIFUSION_EXTENSION__: boolean
/** Telegram downloads: WIFIFUSION_TELEGRAM. */
declare const __WIFIFUSION_TELEGRAM__: boolean
/** Torrent and magnet downloads: WIFIFUSION_TORRENTS. */
declare const __WIFIFUSION_TORRENTS__: boolean
/** Usenet (NZB) downloads: WIFIFUSION_USENET. */
declare const __WIFIFUSION_USENET__: boolean
