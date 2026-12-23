// The desktop window's own title bar. The native one is removed only after this
// has mounted, so a page that never gets here keeps a way to move and close.
import { useEffect, useState } from 'react'
import { windowCommand } from './desktopShell'
import { CloseIcon, MinimizeIcon, NoteIcon, PailIcon, PinIcon } from './icons'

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
  picking?: boolean
  onPick?: () => void
  queueOpen?: boolean
  onQueue?: () => void
  /** Runs before the window closes, so a temporary size is not the one remembered. */
  onClose?: () => Promise<unknown>
}

export default function TitleBar({ picking, onPick, queueOpen, onQueue, onClose }: Props) {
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
    <header className="mini-bar" data-tauri-drag-region>
      <span className="mini-bar-name" data-tauri-drag-region>Buckit</span>
      <span className="mini-bar-drag" data-tauri-drag-region />
      {onPick && <button type="button" aria-label="버킷" aria-pressed={picking} onClick={onPick}><NoteIcon /></button>}
      {onQueue && <button type="button" aria-label="재생 대기열" aria-pressed={queueOpen} onClick={onQueue}><PailIcon /></button>}
      <button type="button" aria-label="항상 위" aria-pressed={pinned} onClick={togglePin}><PinIcon /></button>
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
    </header>
  )
}
