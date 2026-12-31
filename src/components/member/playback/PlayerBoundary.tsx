// One per player surface (FEAT-playback-player-redesign step 1.2). The bar, panel,
// tray, lyrics viewer and YouTube dock share one persisted island, so without this a
// single render error removes all of them until the next full load.
//
// It catches what React can catch: render, lifecycle and effects. A throw in an event
// handler or a promise does not unmount anything and never reaches here.
import type { ReactNode } from 'react'
import { Component } from 'react'

const LINES = {
  bar: '재생 바를 표시하지 못했어요',
  panel: '대기열을 표시하지 못했어요',
  tray: '버킷을 표시하지 못했어요',
  lyrics: '가사를 표시하지 못했어요',
  youtube: 'YouTube를 표시하지 못했어요',
  mini: '플레이어를 표시하지 못했어요',
} as const

export type PlayerSurface = keyof typeof LINES

interface Props {
  surface: PlayerSurface
  children: ReactNode
  /** For a surface the member opened: a way out besides retrying. */
  onClose?: () => void
  /** Runs once per failure, to drop state the dead surface can no longer show. */
  onError?: () => void
  /** For a surface that is the whole document, what has to stand around the line. */
  frame?: (line: ReactNode) => ReactNode
}

export class PlayerBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true }
  }

  componentDidCatch(): void {
    this.props.onError?.()
  }

  render(): ReactNode {
    const { surface, children, onClose, frame } = this.props
    if (!this.state.failed)
      return children
    const line = (
      <div className="player-boundary" data-surface={surface} role="alert">
        <span>{LINES[surface]}</span>
        <button type="button" onClick={() => this.setState({ failed: false })}>다시 시도</button>
        {onClose && <button type="button" onClick={onClose}>닫기</button>}
      </div>
    )
    return frame ? frame(line) : line
  }
}
