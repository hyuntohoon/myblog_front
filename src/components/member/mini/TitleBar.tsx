// The window's own buttons, drawn over whatever is below them: no bar, no line.
// The native title bar is removed only after this has mounted, so a page that never
// gets here keeps a way to move and close.
import type { ReactNode } from 'react'
import { useEffect, useState } from 'react'
import { isDesktopShell, windowCommand } from './desktopShell'
import { BackIcon, CloseIcon, MinimizeIcon, PailIcon, PinIcon, QueueIcon } from './icons'

const PIN_KEY = 'mini:pin'

function readPin(): boolean {
  try {
    return localStorage.getItem(PIN_KEY) !== 'off'
  }
  catch {
    return true
  }
}

interface Props {
  /** Present while a list covers the player: the way back takes the first place. */
  onBack?: () => void
  onPick?: () => void
  onQueue?: () => void
  /** Drawn before the window buttons. */
  children?: ReactNode
  /** Over a cover the buttons are light, whatever the theme. */
  overCover?: boolean
  /** Runs before the window closes, so a temporary size is not the one remembered. */
  onClose?: () => Promise<unknown>
}

export default function TitleBar({ onBack, onPick, onQueue, children, overCover = false, onClose }: Props) {
  const [pinned, setPinned] = useState(readPin)

  useEffect(() => void windowCommand('set_decorations', false), [])
  useEffect(() => void windowCommand('set_always_on_top', pinned), [pinned])

  const togglePin = () => {
    setPinned(!pinned)
    try {
      localStorage.setItem(PIN_KEY, pinned ? 'off' : 'on')
    }
    catch { /* storage unavailable: the choice lasts for this window only */ }
  }

  return (
    <header className="mini-bar" data-over={overCover || undefined} data-tauri-drag-region>
      {onBack && <button type="button" aria-label="뒤로" title="뒤로" onClick={onBack}><BackIcon /></button>}
      {onPick && <button type="button" aria-label="버킷" title="버킷" onClick={onPick}><PailIcon /></button>}
      {onQueue && <button type="button" aria-label="대기열" title="대기열" onClick={onQueue}><QueueIcon /></button>}
      <span className="mini-bar-drag" data-tauri-drag-region />
      {children}
      {isDesktopShell() && (
        <>
          <button type="button" aria-label="항상 위" title="항상 위" aria-pressed={pinned} onClick={togglePin}><PinIcon /></button>
          <button type="button" aria-label="최소화" onClick={() => void windowCommand('minimize')}><MinimizeIcon /></button>
          <button
	type="button"
	className="mini-bar-close"
	aria-label="닫기"
	onClick={() => void (async () => {
              await onClose?.()
              await windowCommand('close')
            })()}
          >
            <CloseIcon />
          </button>
        </>
      )}
    </header>
  )
}
