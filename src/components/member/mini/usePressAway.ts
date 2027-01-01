// A press outside an open popover closes it.
import type { RefObject } from 'react'
import { useEffect, useRef } from 'react'

export function usePressAway(open: boolean, onClose: () => void, box: RefObject<HTMLElement | null>): void {
  const latest = useRef(onClose)
  latest.current = onClose
  useEffect(() => {
    if (!open)
      return
    const away = (e: Event) => {
      if (!box.current?.contains(e.target as Node))
        latest.current()
    }
    document.addEventListener('pointerdown', away)
    return () => document.removeEventListener('pointerdown', away)
  }, [open, box])
}
