// The mini player's one surface. It owns layout only: playback state and commands
// come from the shared session, the lyric from the shared document hook.
import type { ReactNode } from 'react'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { goLogin, isLoggedIn } from '@lib/auth'
import { getAuthIdentity, subscribeAuthIdentity } from '@lib/authIdentity'
import { playbackSession } from '@lib/playback/session'
import { canControlPlayback, PlaybackOwnerBanner, usePlaybackViewModel } from '../playback/PlaybackPanel'
import { PlayerBoundary } from '../playback/PlayerBoundary'
import { seekPlayback, togglePlaybackLiked } from '../playback/PlaybackControls'
import { focusIndexForMs, leadMsForStyle } from '../lyrics/LyricsViewer'
import { sentenceSpans } from '../lyrics/sentenceSpans'
import { useLyricsDocument } from '../lyrics/useLyricsDocument'
import { setRemoteOnly } from '@lib/playback/remoteOnly'
import BucketPicker from './BucketPicker'
import type { PickNotice } from './BucketPicker'
import { isDesktopShell } from './desktopShell'
import TitleBar from './TitleBar'
import QueueView from './QueueView'
import { useRoomyWindow } from './useRoomyWindow'
import { LyricFontPicker } from '../lyrics/LyricFontPicker'
import { useLyricFont } from '../lyrics/lyricFont'
import { LyricsLine, readStoredStyle } from '../lyrics/LyricsLine'
import { useDismissable } from '@lib/useDismissable'
import { useCoverAccent } from './coverAccent'
import { useShape } from './useShape'
import { useQuiet } from './useQuiet'
import { useLyricZoom } from './useLyricZoom'
import { useBrowsePause } from './useBrowsePause'
import VolumeSlider from './VolumeSlider'
import DevicePicker from './DevicePicker'
import { NextIcon, PauseIcon, PlayIcon, PrevIcon } from './icons'

const LYRICS_KEY = 'mini:lyrics'

export function readStoredLyrics(): boolean {
  try {
    return localStorage.getItem(LYRICS_KEY) === 'on'
  }
  catch {
    return false
  }
}

function formatMs(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms))
    return '—'
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

export function MiniLyrics({ trackId, positionMs, cover, zoom, onSeek, fontsOpen, onFonts }: {
  trackId: string
  zoom: number
  positionMs: number | null
  cover: string | null
  onSeek: ((ms: number) => void) | null
  fontsOpen: boolean
  onFonts: () => void
}) {
  const { phase, segs, showKo, setShowKo, emptyText, reload } = useLyricsDocument(trackId)
  // The same style choice and line component as the web viewer.
  const [style] = useState(readStoredStyle)
  const { face, loaded: fontLoaded } = useLyricFont('mini')
  const synced = segs.some(s => s.start_ms != null)
  const focus = synced && positionMs != null ?
    focusIndexForMs(segs, positionMs + leadMsForStyle(style)) :
    -1
  const lines = useRef<(HTMLButtonElement | null)[]>([])
  const { browsing, hold, resume } = useBrowsePause()
  const register = useCallback((i: number, el: HTMLButtonElement | null) => {
    lines.current[i] = el
  }, [])
  const tap = useRef((_: number) => {})
  tap.current = (i) => {
    resume()
    const start = segs[i]?.start_ms
    if (start != null)
      onSeek?.(start)
  }
  const onTap = useCallback((i: number) => tap.current(i), [])
  useEffect(() => {
    if (!browsing)
      lines.current[focus]?.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
  }, [focus, showKo, zoom, browsing, face, fontLoaded])
  const hasKo = segs.some(s => s.text_ko)
  // A sentence split over lines is lifted and spaced as one.
  const spans = sentenceSpans(segs)
  const grouped = spans.some(([from, to]) => to > from)
  // The low window has two rows: inside a sentence they page by pairs from its
  // first line, so the earlier half stays while the later one is sung.
  const held = focus < 0 ? -1 : focus - (focus - spans[focus][0]) % 2

  return (
    <div className="mini-lyrics" data-lyv-style={style} data-synced={synced || undefined} data-lyv-grouped={grouped || undefined} data-lyv-browse={browsing ? '' : undefined} style={{ '--lyric-face': face || undefined } as React.CSSProperties}>
      <div className={cover ? 'lyv-bg' : 'lyv-bg is-empty'} style={cover ? { backgroundImage: `url("${cover}")` } : undefined} aria-hidden="true" />
      <div className="lyv-bg-overlay" aria-hidden="true" />
      {phase.k === 'loading' && <div className="mini-lyrics-note">불러오는 중…</div>}
      {phase.k === 'error' && (
        <div className="mini-lyrics-note">
          가사를 불러오지 못했어요
          <button type="button" onClick={() => reload()}>다시 시도</button>
        </div>
      )}
      {phase.k === 'ready' && segs.length === 0 && <div className="mini-lyrics-note">{emptyText}</div>}
      {phase.k === 'ready' && segs.length > 0 && (
        <>
          <div className="mini-tools">
            {hasKo && (
              <button type="button" className="mini-ko" aria-pressed={showKo} onClick={() => setShowKo(v => !v)}>번역</button>
            )}
            <button type="button" className="mini-ko" aria-expanded={fontsOpen} onClick={onFonts}>글꼴</button>
          </div>
          <div
	className="mini-scroll"
	// Ctrl + wheel is the text size, not scrolling.
	onWheel={e => !e.ctrlKey && synced && hold()}
	onTouchMove={() => synced && hold()}
          >
            {segs.map((s, i) => {
              const [from, to] = spans[i]
              // The flat style keeps its sung/unsung colours: its group look is
              // not decided yet.
              const mate = style !== 'flat' && i !== focus && focus >= from && focus <= to
              const tier = !synced ? 'is-near' : i === focus ? 'is-focus' : mate ? 'is-mate' : Math.abs(i - focus) === 1 ? 'is-near' : 'is-far'
              const rel = !synced ? '' : i < focus ? ' is-past' : i > focus ? ' is-ahead' : ''
              const join = i < to ? ' join-next' : ''
              const row = held >= 0 && (i === held || i === held + 1) ? ' in-strip' : ''
              return (
                <LyricsLine
	key={s.i}
	i={i}
	text={s.text}
	textKo={showKo && s.text_ko && s.text_ko !== s.text ? s.text_ko : null}
	cls={`lyv-line ${tier}${rel}${join}${row}`}
	register={register}
	onTap={onTap}
                />
              )
            })}
          </div>
        </>
      )}
    </div>
  )
}

function Player() {
  const { state, current, elapsedMs, durationMs } = usePlaybackViewModel()
  const [lyrics, setLyrics] = useState(readStoredLyrics)
  const shape = useShape(lyrics)
  const zoom = useLyricZoom(lyrics)
  const [notice, setNotice] = useState('')
  const [view, setView] = useState<'pick' | 'queue' | null>(null)
  const [picked, setPicked] = useState<PickNotice | null>(null)
  const desktop = isDesktopShell()
  const [fontsOpen, setFontsOpen] = useState(false)
  const fontsRef = useRef<HTMLDivElement>(null)

  const external = state.external
  const trackId = external?.spotifyTrackId ?? playbackSession.currentSpotifyTrackId()
  const title = current?.title ?? external?.title ?? ''
  const artist = current?.artist ?? external?.artist ?? ''
  const cover = current?.cover ?? external?.albumCoverUrl ?? null
  const known = Boolean(current || external)
  const accent = useCoverAccent(cover)
  const canControl = canControlPlayback(state)
  const starting = state.pendingItemId != null || state.pendingLabel != null
  const disabled = !canControl || state.noActiveDevice || starting || !known

  useEffect(() => {
    setRemoteOnly(desktop)
    return () => setRemoteOnly(false)
  }, [desktop])
  useEffect(() => playbackSession.watchExternalPlayback({ whileIdle: true }), [])
  useEffect(() => {
    if (trackId)
      playbackSession.loadLiked(trackId)
  }, [trackId])
  useEffect(() => setNotice(''), [trackId])

  const toggleLyrics = () => {
    setLyrics(!lyrics)
    try {
      localStorage.setItem(LYRICS_KEY, lyrics ? 'off' : 'on')
    }
    catch { /* storage unavailable: the choice lasts for this window only */ }
  }
  // Here, not in MiniLyrics: that one remounts on every song.
  const showFonts = fontsOpen && lyrics && known && view === null && shape === 'stage'
  useDismissable(showFonts, () => setFontsOpen(false), fontsRef, { trapFocus: false, autoFocus: false })
  const canSeek = !disabled && state.capabilityTier === 'full' && Boolean(durationMs)

  const controls = (
    <div className="mini-ctl">
      <button type="button" disabled={disabled} aria-label="이전 곡" onClick={() => void playbackSession.previous()}><PrevIcon /></button>
      <button type="button" className="mini-play" disabled={disabled} aria-label={state.playing ? '일시정지' : '재생'} onClick={() => void playbackSession.togglePlay()}>
        {state.playing ? <PauseIcon /> : <PlayIcon />}
      </button>
      <button type="button" disabled={disabled} aria-label="다음 곡" onClick={() => void playbackSession.next()}><NextIcon /></button>
    </div>
  )
  const seek = (
    <div className="mini-seek">
      <span>{formatMs(elapsedMs)}</span>
      <input
	type="range"
	aria-label="재생 위치"
	min={0}
	max={durationMs ?? 0}
	value={Math.min(elapsedMs, durationMs ?? 0)}
	disabled={!canSeek}
	onChange={e => void seekPlayback(Number(e.target.value), setNotice)}
      />
      <span>{formatMs(durationMs)}</span>
    </div>
  )
  const lyricsButton = <button type="button" className="mini-chip" aria-pressed={lyrics} onClick={toggleLyrics}>가사</button>
  const words = trackId ?
    (
      <MiniLyrics
	key={trackId}
	trackId={trackId}
	positionMs={state.anchor ? elapsedMs : null}
	cover={cover}
	zoom={zoom}
	onSeek={canSeek ? ms => void seekPlayback(ms, setNotice) : null}
	fontsOpen={showFonts}
	onFonts={() => setFontsOpen(v => !v)}
      />
    ) :
    <div className="mini-lyrics"><div className="mini-lyrics-note">이 곡은 가사를 볼 수 없어요</div></div>
  const copy = (
    <div className="mini-copy">
      <div className="mini-title">{title}</div>
      <div className="mini-artist">{artist}</div>
    </div>
  )
  const error = notice || (state.notice?.tone === 'error' ? state.notice.message : '')
  const browsing = view !== null || !known
  // Lyrics fill the window; the bar and the controls float over them, so showing
  // or hiding those never resizes the words.
  const immersive = lyrics && !browsing && shape === 'stage'
  const quiet = useQuiet(lyrics && !browsing && state.playing)
  // Only a list the member opened grows the window; the idle picker does not.
  const restoreSize = useRoomyWindow(desktop && view !== null)
  // With nothing playing the picker is the idle screen: ♫ opens it and never closes it.
  const openPick = () => setView(v => (known && v === 'pick') ? null : 'pick')
  const openQueue = () => setView(v => v === 'queue' ? null : 'queue')

  return (
    <main
	className="mini"
	data-shape={shape}
	data-desktop={desktop || undefined}
	data-browsing={browsing || undefined}
	data-immersive={immersive || undefined}
	data-quiet={quiet || undefined}
	style={{ '--lyric-zoom': zoom, ...(accent && { '--color-accent': accent }) } as React.CSSProperties}
    >
      {desktop ?
(
        <TitleBar
	picking={browsing && view !== 'queue'}
	onPick={openPick}
	queueOpen={view === 'queue'}
	onQueue={openQueue}
	onClose={restoreSize}
        />
      ) :
        (
          <nav className="mini-modes" aria-label="목록">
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

      {!browsing && shape !== 'row' && (
        <div className="mini-stage">
          {lyrics ? words : <div className="mini-art">{cover && <img src={cover} alt="" />}</div>}
          <div className="mini-over">
            {controls}
            {shape === 'strip' && lyricsButton}
            {shape === 'stage' && !immersive && seek}
          </div>
        </div>
      )}

      <div className="mini-foot">
      {immersive && seek}
      {!browsing && shape !== 'strip' && (
        <div className="mini-now">
          {shape === 'row' && <div className="mini-cover">{cover && <img src={cover} alt="" />}</div>}
          {copy}
          {shape === 'row' && controls}
          {lyricsButton}
          {shape === 'stage' && (
            <button
	type="button"
	className="mini-like"
	aria-label={state.liked === 'liked' ? '좋아요 취소' : '좋아요'}
	aria-pressed={state.liked === 'liked'}
	disabled={state.liked !== 'liked' && state.liked !== 'unliked'}
	onClick={() => void togglePlaybackLiked(setNotice)}
            >
              {state.liked === 'liked' ? '♥' : '♡'}
            </button>
          )}
        </div>
      )}

      {shape === 'stage' && view !== 'queue' && (
        <div className="mini-output">
        <DevicePicker
	name={state.device?.name ?? external?.deviceName ?? null}
	devices={state.devices}
	activeId={state.activeDeviceId}
	playing={state.playing}
        />
        <VolumeSlider percent={state.volumePercent} disabled={!canControl || state.noActiveDevice} />
        </div>
      )}
      </div>

      {showFonts && (
        <div className="mini-fonts" ref={fontsRef} role="dialog" aria-label="가사 글꼴">
          <button type="button" className="mini-fonts-x" aria-label="글꼴 닫기" onClick={() => setFontsOpen(false)}>✕</button>
          <LyricFontPicker />
        </div>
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
    </main>
  )
}

// The desktop window has no native title bar, so a failed render keeps ours.
function failedWindow(line: ReactNode) {
  return (
    <main className="mini">
      {isDesktopShell() && <TitleBar />}
      {line}
    </main>
  )
}

export default function MiniPlayer() {
  return (
    <PlayerBoundary surface="mini" frame={failedWindow}>
      <Gate />
    </PlayerBoundary>
  )
}

function Gate() {
  // Subscribed so a login or logout in another window swaps the gate.
  useSyncExternalStore(subscribeAuthIdentity, getAuthIdentity, getAuthIdentity)
  if (!isLoggedIn()) {
    return (
      <main className="mini">
        {isDesktopShell() && <TitleBar />}
        <div className="mini-idle">
          <span>웹에서 쓰던 계정으로 로그인해 주세요.</span>
          <button type="button" onClick={() => void goLogin()}>로그인</button>
        </div>
      </main>
    )
  }
  return <Player />
}
