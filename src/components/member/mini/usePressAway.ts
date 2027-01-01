// What the window's popovers share: a press outside closes one, and one opened with
// the mouse leaves no focus behind.
import type { MouseEvent, RefObject } from 'react'
import { useEffect, useRef } from 'react'

/**
 * Call before opening. Closing gives the focus back to whatever had it, and Space
 * there would open the popover again instead of pausing. The keyboard (no click
 * count) keeps its place.
 */
export function dropMouseFocus(e: MouseEvent<HTMLElement>): void {
  if (e.detail > 0)
    e.currentTarget.blur()
}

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
