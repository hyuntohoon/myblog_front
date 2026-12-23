// FEAT-mini-player: the desktop mini window never makes sound itself (no in-page
// SDK device, no YouTube video). It drives an open Spotify app instead. A module
// of its own so tests that replace the playback adapters keep it.
let remoteOnly = false

export function setRemoteOnly(value: boolean): void {
  remoteOnly = value
}

export function isRemoteOnly(): boolean {
  return remoteOnly
}
