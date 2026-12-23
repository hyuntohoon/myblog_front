// The mini player's one surface. It owns layout only: playback state and commands
// come from the shared session, the lyric from the shared document hook.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { goLogin, isLoggedIn } from '@lib/auth'
import { getAuthIdentity, subscribeAuthIdentity } from '@lib/authIdentity'
import { playbackSession } from '@lib/playback/session'
import { canControlPlayback, PlaybackOwnerBanner, usePlaybackViewModel } from '../playback/PlaybackPanel'
import { seekPlayback, togglePlaybackLiked } from '../playback/PlaybackControls'
import { focusIndexForMs, leadMsForStyle } from '../lyrics/LyricsViewer'
import { useLyricsDocument } from '../lyrics/useLyricsDocument'
import { setRemoteOnly } from '@lib/playback/remoteOnly'
import BucketPicker from './BucketPicker'
import type { PickNotice } from './BucketPicker'
import { isDesktopShell } from './desktopShell'
import TitleBar from './TitleBar'
import QueueView from './QueueView'
import { useRoomyWindow } from './useRoomyWindow'

export const MINI_MODES = [
  { key: 'full', label: '가사 보기' },
  { key: 'bar', label: '작게' },
  { key: 'tiny', label: '아주 작게' },
  { key: 'only', label: '가사만' },
] as const
export type MiniMode = typeof MINI_MODES[number]['key']

const MODE_KEY = 'mini:mode'
/** Owner decision 2026-12-23: the mini also notices music started while it sits idle. */
export const IDLE_READ_MS = 30_000

export function readStoredMode(): MiniMode {
  try {
    const stored = localStorage.getItem(MODE_KEY)
    return MINI_MODES.find(m => m.key === stored)?.key ?? 'full'
  }
  catch {
    return 'full'
  }
}

function formatMs(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms))
    return '—'
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

function MiniLyrics({ trackId, positionMs }: { trackId: string, positionMs: number | null }) {
  const { phase, segs, showKo, setShowKo, emptyText, reload } = useLyricsDocument(trackId)
  const synced = segs.some(s => s.start_ms != null)
  const focus = synced && positionMs != null ?
    focusIndexForMs(segs, positionMs + leadMsForStyle('flat')) :
    -1
  const lineRef = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    lineRef.current?.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
  }, [focus])
  const hasKo = segs.some(s => s.text_ko)

  if (phase.k === 'loading')
    return <div className="mini-lyrics is-empty">가사를 불러오는 중…</div>
  if (phase.k === 'error') {
    return (
      <div className="mini-lyrics is-empty">
        가사를 불러오지 못했어요
        <button type="button" onClick={() => reload()}>다시 시도</button>
      </div>
    )
  }
  if (segs.length === 0)
    return <div className="mini-lyrics is-empty">{emptyText}</div>
  return (
    <div className="mini-lyrics" data-synced={synced || undefined}>
      {hasKo && (
        <button type="button" className="mini-ko" aria-pressed={showKo} onClick={() => setShowKo(v => !v)}>번역</button>
      )}
      {segs.map((s, i) => (
        <p
	key={s.i}
	ref={i === focus ? lineRef : undefined}
	className={i === focus ? 'is-on' : i === focus + 1 ? 'is-next' : undefined}
        >
          {s.text || '♪'}
          {showKo && s.text_ko && s.text_ko !== s.text && <small>{s.text_ko}</small>}
        </p>
      ))}
    </div>
  )
}

function Player() {
  const { state, current, elapsedMs, durationMs } = usePlaybackViewModel()
  const [mode, setMode] = useState<MiniMode>(readStoredMode)
  const [notice, setNotice] = useState('')
  const [view, setView] = useState<'pick' | 'queue' | null>(null)
  const [picked, setPicked] = useState<PickNotice | null>(null)
  const desktop = isDesktopShell()

  const external = state.external
  const trackId = external?.spotifyTrackId ?? playbackSession.currentSpotifyTrackId()
  const title = current?.title ?? external?.title ?? ''
  const artist = current?.artist ?? external?.artist ?? ''
  const cover = current?.cover ?? external?.albumCoverUrl ?? null
  const known = Boolean(current || external)
  const canControl = canControlPlayback(state)
  const starting = state.pendingItemId != null || state.pendingLabel != null
  const disabled = !canControl || state.noActiveDevice || starting || !known

  useEffect(() => {
    setRemoteOnly(desktop)
    return () => setRemoteOnly(false)
  }, [desktop])
  useEffect(() => playbackSession.watchExternalPlayback(), [])
  useEffect(() => {
    if (state.playing)
      return
    const id = window.setInterval(() => {
      if (document.visibilityState !== 'hidden')
        void playbackSession.syncFromLive()
    }, IDLE_READ_MS)
    return () => window.clearInterval(id)
  }, [state.playing])
  useEffect(() => {
    if (trackId)
      playbackSession.loadLiked(trackId)
  }, [trackId])
  useEffect(() => setNotice(''), [trackId])

  const choose = (next: MiniMode) => {
    setMode(next)
    try {
      localStorage.setItem(MODE_KEY, next)
    }
    catch { /* storage unavailable: the choice lasts for this window only */ }
  }

  const playButton = (
    <button type="button" className="mini-play" disabled={disabled} aria-label={state.playing ? '일시정지' : '재생'} onClick={() => void playbackSession.togglePlay()}>
      {state.playing ? 'Ⅱ' : '▶'}
    </button>
  )
  const nextButton = <button type="button" disabled={disabled} aria-label="다음 곡" onClick={() => void playbackSession.next()}>⏭</button>
  const prevButton = <button type="button" disabled={disabled} aria-label="이전 곡" onClick={() => void playbackSession.previous()}>⏮</button>
  const error = notice || (state.notice?.tone === 'error' ? state.notice.message : '')
  const browsing = view !== null || !known
  // Only a list the member opened grows the window; the idle picker does not.
  const restoreSize = useRoomyWindow(desktop && view !== null)
  // With nothing playing the picker is the idle screen: ♫ opens it and never closes it.
  const openPick = () => setView(v => (known && v === 'pick') ? null : 'pick')
  const openQueue = () => setView(v => v === 'queue' ? null : 'queue')

  return (
    <main className="mini" data-mode={mode} data-desktop={desktop || undefined} data-browsing={browsing || undefined}>
      {desktop ?
(
        <TitleBar
	modes={MINI_MODES}
	mode={mode}
	onMode={choose}
	picking={browsing && view !== 'queue'}
	onPick={openPick}
	queueOpen={view === 'queue'}
	onQueue={openQueue}
	onClose={restoreSize}
        />
      ) :
        (
          <nav className="mini-modes" aria-label="미니 플레이어 모양">
            {MINI_MODES.map(m => (
              <button key={m.key} type="button" aria-pressed={mode === m.key} onClick={() => choose(m.key)}>{m.label}</button>
            ))}
            <button type="button" aria-pressed={browsing && view !== 'queue'} onClick={openPick}>버킷</button>
            <button type="button" aria-pressed={view === 'queue'} onClick={openQueue}>대기열</button>
          </nav>
        )}

      {view === 'queue' && <QueueView playing={state.playing} />}
      {browsing && view !== 'queue' && (
        <BucketPicker
	idle={!known}
	playing={state.playing}
	busy={starting}
	onNotice={setPicked}
	onOpen={() => setView('pick')}
	onPlayed={() => setView(null)}
        />
      )}

      {!browsing && mode !== 'only' && (
        <div className="mini-now">
          <div className="mini-cover">{cover && <img src={cover} alt="" />}</div>
          <div className="mini-copy">
            <div className="mini-title">{title}</div>
            <div className="mini-artist">{artist}</div>
          </div>
          {mode === 'tiny' ?
(
<>
{playButton}
{nextButton}
</>
) :
(
            <button
	type="button"
	className="mini-like"
	aria-label={state.liked === 'liked' ? '좋아요 해제' : '좋아요'}
	aria-pressed={state.liked === 'liked'}
	disabled={state.liked !== 'liked' && state.liked !== 'unliked'}
	onClick={() => void togglePlaybackLiked(setNotice)}
            >
              {state.liked === 'liked' ? '♥' : '♡'}
            </button>
          )}
        </div>
      )}

      {!browsing && (mode === 'full' || mode === 'bar') && (
        <>
          <div className="mini-seek">
            <span>{formatMs(elapsedMs)}</span>
            <input
	type="range"
	aria-label="재생 위치"
	min={0}
	max={durationMs ?? 0}
	value={Math.min(elapsedMs, durationMs ?? 0)}
	disabled={disabled || state.capabilityTier !== 'full' || !durationMs}
	onChange={e => void seekPlayback(Number(e.target.value), setNotice)}
            />
            <span>{formatMs(durationMs)}</span>
          </div>
          <div className="mini-ctl">
{prevButton}
{playButton}
{nextButton}
          </div>
          {(state.device?.name ?? external?.deviceName) && (
            <div className="mini-device">{state.device?.name ?? external?.deviceName}</div>
          )}
        </>
      )}

      <PlaybackOwnerBanner state={state} />
      {picked && (
        <div className="mini-toast" role="status">
          <span>{picked.message}</span>
          {picked.undo && <button type="button" onClick={() => void picked.undo?.().then(r => setPicked({ message: r.message, undo: null }))}>되돌리기</button>}
          {picked.openSpotify && <a href="spotify:">Spotify 열기</a>}
          <button type="button" aria-label="안내 닫기" onClick={() => setPicked(null)}>✕</button>
        </div>
      )}
      {error && <div className="mini-error" role="alert">{error}</div>}

      {!browsing && (mode === 'full' || mode === 'only') && (
        trackId ?
          <MiniLyrics key={trackId} trackId={trackId} positionMs={state.anchor ? elapsedMs : null} /> :
          <div className="mini-lyrics is-empty">이 곡은 가사를 찾을 수 없어요</div>
      )}
    </main>
  )
}

export default function MiniPlayer() {
  // Subscribed so a login or logout in another window swaps the gate.
  useSyncExternalStore(subscribeAuthIdentity, getAuthIdentity, getAuthIdentity)
  if (!isLoggedIn()) {
    return (
      <main className="mini">
        {isDesktopShell() && <TitleBar />}
        <div className="mini-idle">
          <strong>로그인이 필요해요</strong>
          <span>웹에서 쓰던 계정으로 로그인합니다.</span>
          <button type="button" onClick={() => void goLogin()}>로그인</button>
        </div>
      </main>
    )
  }
  return <Player />
}
