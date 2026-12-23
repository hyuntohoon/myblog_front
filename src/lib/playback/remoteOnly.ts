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

const DEVICE_KEY = 'mini:device'

/** The device picked in the mini window; a wake-up of an idle device tries it first. */
export function preferredDevice(): string | null {
  try {
    return localStorage.getItem(DEVICE_KEY)
  }
  catch {
    return null
  }
}

export function setPreferredDevice(id: string): void {
  try {
    localStorage.setItem(DEVICE_KEY, id)
  }
  catch { /* storage unavailable: computers are tried first */ }
}
