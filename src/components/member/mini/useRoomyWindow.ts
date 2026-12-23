// A short window cannot hold a list. Grow it while one is open, then give the
// old size and place back unless the member resized it in between.
import { useCallback, useEffect, useRef } from 'react'
import { windowCommand } from './desktopShell'

export const ROOMY = { width: 360, height: 560 }
const SHORT_BELOW = 420
/** Kept outside the page's memory: Alt+F4 closes without giving the size back. */
const GROWN_KEY = 'mini:grown'

interface Saved { width: number, height: number, x: number, y: number, grown: { width: number, height: number } }

function store(saved: Saved | null): void {
  try {
    if (saved)
      localStorage.setItem(GROWN_KEY, JSON.stringify(saved))
    else localStorage.removeItem(GROWN_KEY)
  }
  catch { /* storage unavailable: only the Alt+F4 recovery is lost */ }
}

function leftOver(): Saved | null {
  try {
    return JSON.parse(localStorage.getItem(GROWN_KEY) ?? 'null') as Saved | null
  }
  catch {
    return null
  }
}

async function giveBack(saved: Saved): Promise<void> {
  await windowCommand('set_size', { Logical: { width: saved.width, height: saved.height } })
  await windowCommand('set_position', { Logical: { x: saved.x, y: saved.y } })
}

export function useRoomyWindow(open: boolean): () => Promise<void> {
  const before = useRef<Saved | null>(null)

  const restore = useCallback(async () => {
    const saved = before.current
    before.current = null
    if (!saved)
      return
    store(null)
    const untouched = Math.abs(window.innerWidth - saved.grown.width) <= 2 && Math.abs(window.innerHeight - saved.grown.height) <= 2
    if (untouched)
      await giveBack(saved)
  }, [])

  // A run that closed while grown was remembered at that size.
  useEffect(() => {
    const saved = leftOver()
    if (saved && !before.current) {
      store(null)
      void giveBack(saved)
    }
    return () => void restore()
  }, [restore])

  useEffect(() => {
    if (!open) {
      void restore()
      return
    }
    if (before.current || window.innerHeight >= SHORT_BELOW)
      return
    const grown = { width: Math.max(window.innerWidth, ROOMY.width), height: ROOMY.height }
    const saved = { width: window.innerWidth, height: window.innerHeight, x: window.screenX, y: window.screenY, grown }
    before.current = saved
    store(saved)
    // It grows downwards, so move it up first when the screen ends sooner.
    const screenBox = window.screen as Screen & { availTop?: number }
    const top = screenBox.availTop ?? 0
    const bottom = top + screenBox.availHeight
    void (async () => {
      if (screenBox.availHeight > 0 && saved.y + grown.height > bottom)
        await windowCommand('set_position', { Logical: { x: saved.x, y: Math.max(top, bottom - grown.height) } })
      await windowCommand('set_size', { Logical: grown })
    })()
  }, [open, restore])

  return restore
}
