// Ctrl + wheel over the window scales the lyric type. A touchpad pinch arrives
// as the same event. The choice is kept for the next start.
import { useEffect, useState } from 'react'

const KEY = 'mini:lyric-zoom'
export const ZOOM_MIN = 0.7
export const ZOOM_MAX = 2
const STEP = 0.1

const clamp = (n: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(n * 10) / 10))

function readStoredZoom(): number {
  try {
    const n = Number(localStorage.getItem(KEY))
    return n > 0 ? clamp(n) : 1
  }
  catch {
    return 1
  }
}

export function useLyricZoom(active: boolean): number {
  const [zoom, setZoom] = useState(readStoredZoom)

  useEffect(() => {
    if (!active)
      return
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey || e.deltaY === 0)
        return
      // Otherwise the browser zooms the whole page.
      e.preventDefault()
      setZoom(z => clamp(z + (e.deltaY < 0 ? STEP : -STEP)))
    }
    window.addEventListener('wheel', onWheel, { passive: false })
    return () => window.removeEventListener('wheel', onWheel)
  }, [active])

  useEffect(() => {
    try {
      localStorage.setItem(KEY, String(zoom))
    }
    catch { /* storage unavailable: the choice lasts for this window only */ }
  }, [zoom])

  return zoom
}
