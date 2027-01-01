// The ⋯ menu: what is used rarely enough to stay out of sight.
import type { ReactNode } from 'react'
import { useRef, useState } from 'react'
import { useDismissable } from '@lib/useDismissable'
import { MoreIcon } from './icons'
import { usePressAway } from './usePressAway'

export interface MoreItem { label: string, icon?: ReactNode, disabled?: boolean, onSelect: () => void }

export default function MoreMenu({ items }: { items: MoreItem[] }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const close = () => setOpen(false)
  useDismissable(open, close, box, { trapFocus: false, autoFocus: false })
  usePressAway(open, close, box)

  return (
    <div className="mini-more" ref={box}>
      <button type="button" className="mini-ic" aria-label="더 보기" title="더 보기" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}><MoreIcon /></button>
      {open && (
        <div className="mini-pop" role="menu">
          {items.map(item => (
            <button
	key={item.label}
	type="button"
	role="menuitem"
	disabled={item.disabled}
	onClick={() => {
                close()
                item.onSelect()
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
