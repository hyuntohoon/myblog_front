// True once the pointer and keyboard have rested: the lyrics then stand alone.
import { useEffect, useState } from 'react'

export const QUIET_AFTER_MS = 3_000
const ACTIVITY = ['pointermove', 'pointerdown', 'keydown', 'wheel'] as const

export function useQuiet(active: boolean): boolean {
  const [quiet, setQuiet] = useState(false)
  useEffect(() => {
    setQuiet(false)
    if (!active)
      return
    let timer = 0
    const rest = () => {
      // An open list or panel is being read: wait for it to close.
      if (document.querySelector('[aria-expanded="true"], [role="dialog"]'))
        timer = window.setTimeout(rest, QUIET_AFTER_MS)
      else setQuiet(true)
    }
    const wake = () => {
      setQuiet(false)
      window.clearTimeout(timer)
      timer = window.setTimeout(rest, QUIET_AFTER_MS)
    }
    wake()
    ACTIVITY.forEach(name => document.addEventListener(name, wake, { passive: true }))
    return () => {
      window.clearTimeout(timer)
      ACTIVITY.forEach(name => document.removeEventListener(name, wake))
    }
  }, [active])
  return active && quiet
}
