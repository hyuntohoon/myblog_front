// The desktop window's own title bar. The native one is removed only after this
// has mounted, so a page that never gets here keeps a way to move and close.
import { useEffect, useState } from 'react'
import type { MiniMode } from './MiniPlayer'
import { windowCommand } from './desktopShell'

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
  modes?: readonly { key: MiniMode, label: string }[]
  mode?: MiniMode
  onMode?: (mode: MiniMode) => void
  picking?: boolean
  onPick?: () => void
  queueOpen?: boolean
  onQueue?: () => void
  /** Runs before the window closes, so a temporary size is not the one remembered. */
  onClose?: () => Promise<unknown>
}

export default function TitleBar({ modes, mode, onMode, picking, onPick, queueOpen, onQueue, onClose }: Props) {
  const [pinned, setPinned] = useState(readPin)
  const [menu, setMenu] = useState(false)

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
      {modes && <button type="button" aria-label="모양 바꾸기" aria-expanded={menu} onClick={() => setMenu(v => !v)}>▤</button>}
      {onPick && <button type="button" aria-label="버킷" aria-pressed={picking} onClick={onPick}>♫</button>}
      {onQueue && <button type="button" aria-label="재생 대기열" aria-pressed={queueOpen} onClick={onQueue}>☰</button>}
      <button type="button" aria-label="항상 위" aria-pressed={pinned} onClick={togglePin}>📌</button>
      <button type="button" aria-label="최소화" onClick={() => void windowCommand('minimize')}>—</button>
      <button
	type="button"
	className="mini-bar-close"
	aria-label="닫기"
	onClick={() => void (async () => {
        await onClose?.()
        await windowCommand('close')
      })()}
      >
✕
      </button>
      {menu && modes && (
        <div className="mini-bar-menu">
          {modes.map(m => (
            <button
	key={m.key}
	type="button"
	aria-pressed={mode === m.key}
	onClick={() => {
                onMode?.(m.key)
                setMenu(false)
              }}
            >
              {m.label}
            </button>
          ))}
        </div>
      )}
    </header>
  )
}
