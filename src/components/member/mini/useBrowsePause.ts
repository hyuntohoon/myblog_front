// Scrolling the words by hand holds them still for a moment instead of being
// pulled back at the next line. Same wait as the web viewer.
import { useCallback, useEffect, useRef, useState } from 'react'

export const BROWSE_IDLE_MS = 3000

export function useBrowsePause(): { browsing: boolean, hold: () => void, resume: () => void } {
  const [browsing, setBrowsing] = useState(false)
  const timer = useRef<number | undefined>(undefined)

  const resume = useCallback(() => {
    window.clearTimeout(timer.current)
    setBrowsing(false)
  }, [])
  const hold = useCallback(() => {
    window.clearTimeout(timer.current)
    setBrowsing(true)
    timer.current = window.setTimeout(setBrowsing, BROWSE_IDLE_MS, false)
  }, [])
  useEffect(() => () => window.clearTimeout(timer.current), [])

  return { browsing, hold, resume }
}
