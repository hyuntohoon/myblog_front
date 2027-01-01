// The window's keyboard. Keys go by position (`code`), so they work with the
// Korean layout on.
import { useEffect, useRef } from 'react'

export interface MiniKeys {
  toggle: () => void
  /** Seconds to move, signed. */
  seek: (by: number) => void
  /** Percent to change, signed. */
  volume: (by: number) => void
  lyrics: () => void
  queue: () => void
  back: () => void
}

const TICK = 'input[type="checkbox"]'
const TYPES = `select, textarea, [contenteditable], input:not([type="range"], [type="checkbox"])`
const STEP = 5

export function useMiniKeys(keys: MiniKeys): void {
  const latest = useRef(keys)
  latest.current = keys
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target instanceof Element ? e.target : null
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || target?.closest(TYPES))
        return
      // An open popover or panel has the keyboard, Esc included.
      if (document.querySelector('[aria-expanded="true"], [role="dialog"]'))
        return
      const k = latest.current
      const arrows: Record<string, () => void> = {
        ArrowLeft: () => k.seek(-STEP),
        ArrowRight: () => k.seek(STEP),
        ArrowUp: () => k.volume(STEP),
        ArrowDown: () => k.volume(-STEP),
      }
      if (arrows[e.code]) {
        // The queue's row handles and a focused slider use the arrows themselves.
        if (target?.closest('input, .mini-list'))
          return
        e.preventDefault()
        arrows[e.code]()
        return
      }
      const once: Record<string, () => void> = { Space: k.toggle, KeyL: k.lyrics, KeyQ: k.queue, Escape: k.back }
      // A button or checkbox reached with Tab keeps Space for itself.
      if (!once[e.code] || (e.code === 'Space' && target?.closest(`button, a, ${TICK}`)))
        return
      e.preventDefault()
      if (!e.repeat)
        once[e.code]()
    }
    // A control used with the mouse gives the focus back: Space would press it
    // again, and controls shown on focus would stay. One reached with Tab keeps it.
    let pointer = false
    const onPointer = () => {
      pointer = true
    }
    const onTab = (e: KeyboardEvent) => {
      if (e.code === 'Tab')
        pointer = false
    }
    const onClick = (e: MouseEvent) => {
      const control = e.target instanceof Element ? e.target.closest<HTMLElement>(`button, input[type="range"], ${TICK}`) : null
      // A click passed on by a label may carry no count.
      if (e.detail > 0 || (pointer && control?.matches(TICK)))
        control?.blur()
    }
    const onChange = (e: Event) => {
      if (pointer && e.target instanceof HTMLSelectElement)
        e.target.blur()
    }
    document.addEventListener('keydown', onTab, true)
    document.addEventListener('pointerdown', onPointer, true)
    document.addEventListener('change', onChange)
    document.addEventListener('keydown', onKey)
    document.addEventListener('click', onClick)
    return () => {
      document.removeEventListener('keydown', onTab, true)
      document.removeEventListener('pointerdown', onPointer, true)
      document.removeEventListener('change', onChange)
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('click', onClick)
    }
  }, [])
}
