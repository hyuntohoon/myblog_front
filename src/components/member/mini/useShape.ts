// The window's height picks the layout; there is no shape switcher.
import { useSyncExternalStore } from 'react'

export type Shape = 'stage' | 'row' | 'strip'
/** Below this the cover (or the full lyrics) no longer fits above the title. */
export const STAGE_MIN_HEIGHT = 300

export function shapeFor(height: number, lyrics: boolean): Shape {
  if (height >= STAGE_MIN_HEIGHT)
    return 'stage'
  return lyrics ? 'strip' : 'row'
}

function subscribe(onChange: () => void) {
  window.addEventListener('resize', onChange)
  return () => window.removeEventListener('resize', onChange)
}

export function useShape(lyrics: boolean): Shape {
  const height = useSyncExternalStore(subscribe, () => window.innerHeight)
  return shapeFor(height, lyrics)
}
