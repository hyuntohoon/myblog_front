// The app window's one surface. It owns layout only: playback state and commands
// come from the shared session, the lyric from the shared document hook.
import type { ReactNode } from 'react'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { goLogin, isLoggedIn } from '@lib/auth'
import { getAuthIdentity, subscribeAuthIdentity } from '@lib/authIdentity'
import type { BoardAlbum } from '@lib/buckets'
import { setRemoteOnly } from '@lib/playback/remoteOnly'
import { playbackSession } from '@lib/playback/session'
import { useDismissable } from '@lib/useDismissable'
import { LyricFontPicker } from '../lyrics/LyricFontPicker'
import { readShowTranslation, TRANSLATION_KEY } from '../lyrics/LyricsLine'
import { useBriefly } from '../lyrics/useAutoTranslate'
import { seekPlayback, setPlaybackMode, togglePlaybackLiked } from '../playback/PlaybackControls'
import { canControlPlayback, PlaybackOwnerBanner, usePlaybackViewModel } from '../playback/PlaybackPanel'
import { PlayerBoundary } from '../playback/PlayerBoundary'
import BucketPicker from './BucketPicker'
import type { PickNotice } from './BucketPicker'
import { isDesktopShell } from './desktopShell'
import DevicePicker from './DevicePicker'
import { CloseIcon, HeartIcon, LyricsIcon, NextIcon, PauseIcon, PlayIcon, PrevIcon, QueueIcon } from './icons'
import { MiniLyrics } from './MiniLyrics'
import MoreMenu from './MoreMenu'
import NowStrip, { Hairline } from './NowStrip'
import QueueView from './QueueView'
import TitleBar from './TitleBar'
import { useLyricZoom } from './useLyricZoom'
import { useMiniKeys } from './useMiniKeys'
import { useQuiet } from './useQuiet'
import { useRoomyWindow } from './useRoomyWindow'
import { useShape } from './useShape'

const LYRICS_KEY = 'mini:lyrics'
export const NOTICE_MS = 6_000
/** Longer, because it carries a button. */
export const UNDO_MS = 12_000
/** Presses this close together count on from the last one, not from the clock. */
const SEEK_RUN_MS = 1_000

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

function Player() {
  const { state, queue, current, elapsedMs, durationMs } = usePlaybackViewModel()
  const [lyrics, setLyrics] = useState(readStoredLyrics)
  const [wantsKo, setWantsKo] = useState(readShowTranslation)
  const shape = useShape(lyrics)
  const zoom = useLyricZoom(lyrics)
  // An object, so the same words twice are two notices.
  const [notice, setNotice] = useState<{ text: string } | null>(null)
  const say = (text: string) => setNotice({ text })
  const [view, setView] = useState<'pick' | 'queue' | null>(null)
  const [album, setAlbum] = useState<BoardAlbum | null>(null)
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
  const seekRun = useRef({ to: 0, at: 0 })
  useEffect(() => {
    setNotice(null)
    // A run counts on within one song only.
    seekRun.current.at = 0
  }, [trackId])
  useEffect(() => {
    if (!picked)
      return
    const timer = window.setTimeout(setPicked, picked.undo ? UNDO_MS : NOTICE_MS, null)
    return () => window.clearTimeout(timer)
  }, [picked])

  const showLyrics = (on: boolean) => {
    setLyrics(on)
    try {
      localStorage.setItem(LYRICS_KEY, on ? 'on' : 'off')
    }
    catch { /* storage unavailable: the choice lasts for this window only */ }
  }
  // The web settings page's own key, so both read one setting.
  const toggleTranslation = () => {
    setWantsKo(!wantsKo)
    try {
      localStorage.setItem(TRANSLATION_KEY, wantsKo ? 'off' : 'on')
    }
    catch { /* storage unavailable: the choice lasts for this window only */ }
  }
  const showFonts = fontsOpen && lyrics && known && view === null && shape === 'stage'
  useDismissable(showFonts, () => setFontsOpen(false), fontsRef, { trapFocus: false, autoFocus: false })
  const canSeek = !disabled && state.capabilityTier === 'full' && Boolean(durationMs)
  const canLike = state.liked === 'liked' || state.liked === 'unliked'
  const liked = state.liked === 'liked'

  const browsing = view !== null || !known
  const open = (next: 'pick' | 'queue' | null) => {
    setAlbum(null)
    setView(next)
  }
  const openAlbum = (next: BoardAlbum) => {
    setAlbum(next)
    setView('pick')
  }
  const back = () => album ? setAlbum(null) : open(null)

  useMiniKeys({
    toggle: () => !disabled && void playbackSession.togglePlay(),
    seek: (by) => {
      if (!canSeek)
        return
      const from = Date.now() - seekRun.current.at < SEEK_RUN_MS ? seekRun.current.to : elapsedMs
      const to = Math.min(durationMs ?? 0, Math.max(0, from + by * 1000))
      seekRun.current = { to, at: Date.now() }
      void seekPlayback(to, say)
    },
    volume: (by) => {
      if (state.volumePercent != null && canControl && !state.noActiveDevice)
        void setPlaybackMode({ kind: 'volume', percent: Math.min(100, Math.max(0, state.volumePercent + by)) }, say)
    },
    lyrics: () => {
      if (!known)
        return
      showLyrics(view !== null || !lyrics)
      open(null)
    },
    queue: () => open(view === 'queue' ? null : 'queue'),
    back: () => (album || view !== null) && back(),
  })

  const playPause = (
    <button type="button" className="mini-play" disabled={disabled} aria-label={state.playing ? '일시정지' : '재생'} onClick={() => void playbackSession.togglePlay()}>
      {state.playing ? <PauseIcon /> : <PlayIcon />}
    </button>
  )
  const transport = (
    <div className="mini-ctl">
      <button type="button" disabled={disabled} aria-label="이전 곡" onClick={() => void playbackSession.previous()}><PrevIcon /></button>
      {playPause}
      <button type="button" disabled={disabled} aria-label="다음 곡" onClick={() => void playbackSession.next()}><NextIcon /></button>
    </div>
  )
  const seek = (
    <div className="mini-seek" style={{ '--share': durationMs ? Math.min(1, elapsedMs / durationMs) : 0 } as React.CSSProperties}>
      <input
	type="range"
	aria-label="재생 위치"
	aria-valuetext={formatMs(elapsedMs)}
	min={0}
	max={durationMs ?? 0}
	value={Math.min(elapsedMs, durationMs ?? 0)}
	disabled={!canSeek}
	onChange={e => void seekPlayback(Number(e.target.value), say)}
      />
      <span>{formatMs(elapsedMs)}</span>
      <span>{formatMs(durationMs)}</span>
    </div>
  )
  const lyricsButton = <button type="button" className="mini-ic" aria-label="가사" title="가사" aria-pressed={lyrics} onClick={() => showLyrics(!lyrics)}><LyricsIcon /></button>
  const output = (
    <DevicePicker
	name={state.device?.name ?? external?.deviceName ?? null}
	devices={state.devices}
	activeId={state.activeDeviceId}
	playing={state.playing}
	volume={state.volumePercent}
	volumeDisabled={!canControl || state.noActiveDevice}
    />
  )
  const copy = (
    <div className="mini-copy">
      <div className="mini-title" title={title}>{title}</div>
      <div className="mini-artist" title={artist}>{artist}</div>
    </div>
  )
  const art = (className: string) => (
    <div className={className} data-tauri-drag-region>
      {cover && <div className="lyv-bg" style={{ backgroundImage: `url("${cover}")` }} aria-hidden="true" data-tauri-drag-region />}
      {cover && <img src={cover} alt="" draggable={false} data-tauri-drag-region />}
    </div>
  )
  const words = (
    <div className="mini-stage">
      {trackId ?
        (
          <MiniLyrics
	key={trackId}
	trackId={trackId}
	positionMs={state.anchor ? elapsedMs : null}
	cover={cover}
	zoom={zoom}
	wantsKo={wantsKo}
	onSeek={canSeek ? ms => void seekPlayback(ms, say) : null}
	strip={shape === 'strip'}
	title={title}
	artist={artist}
          />
        ) :
        <div className="mini-lyrics" data-lyv-style="flat"><div className="mini-lyrics-note">이 곡은 가사를 볼 수 없어요</div></div>}
    </div>
  )

  // Spotify picks the next song itself while it shuffles, so none is named then.
  const at = state.shuffle ? -1 : queue.findIndex(row => row.itemId === state.currentItemId)
  const next = at < 0 ? null : queue[at + 1] ?? null
  const upNext = (
    <button type="button" className="mini-next" onClick={() => open('queue')}>
      {next ?
        (
          <>
            <span className="mini-cover">{next.cover && <img src={next.cover} alt="" />}</span>
            <span>
              <small>다음</small>
              {[next.title, next.artist].filter(Boolean).join(' · ')}
            </span>
          </>
        ) :
        (
          <>
            <QueueIcon />
            <span>대기열</span>
          </>
        )}
    </button>
  )

  const openFonts = () => {
    showLyrics(true)
    setFontsOpen(true)
  }
  const like = { label: liked ? '좋아요 취소' : '좋아요', disabled: !canLike, onSelect: () => void togglePlaybackLiked(say) }
  const fonts = { label: '가사 글꼴', onSelect: openFonts }
  const translation = { label: '번역 함께 보기', checked: wantsKo, onSelect: toggleTranslation }

  // Lyrics fill the window; the buttons float over them, so showing or hiding
  // those never resizes the words.
  const immersive = lyrics && !browsing && shape === 'stage'
  const quiet = useQuiet(lyrics && !browsing && state.playing)
  const look = browsing ? 'list' : immersive ? 'lyrics' : shape === 'stage' ? 'cover' : shape
  // With nothing playing the picker is the idle screen: there is nothing behind it.
  const leaves = album !== null || view === 'queue' || (known && view !== null)
  // Only a list the member opened grows the window; the idle picker does not.
  const restoreSize = useRoomyWindow(desktop && view !== null)

  const said = useBriefly(notice?.text ?? null, NOTICE_MS, 'said', notice)
  const failed = state.notice?.tone === 'error' ? state.notice : null
  // No device is a state, not an event: its line stays while the buttons are off.
  const failure = useBriefly(failed?.message ?? null, failed?.reason === 'no-active-device' ? null : NOTICE_MS, 'session', failed)
  const error = said ?? failure

  return (
    <main
	className="mini"
	data-look={look}
	data-desktop={desktop || undefined}
	data-quiet={quiet || undefined}
	style={{ '--lyric-zoom': zoom } as React.CSSProperties}
    >
      <TitleBar
	onBack={leaves ? back : undefined}
	onPick={browsing ? undefined : () => open('pick')}
	onQueue={leaves || look === 'cover' ? undefined : () => open('queue')}
	overCover={look === 'cover' && Boolean(cover)}
	onClose={restoreSize}
      >
        {immersive && <MoreMenu items={[like, translation, fonts]} />}
      </TitleBar>

      {view === 'queue' && <QueueView playing={state.playing} />}
      {browsing && view !== 'queue' && (
        <BucketPicker
	idle={!known}
	playing={state.playing}
	busy={starting}
	album={album}
	onAlbum={openAlbum}
	output={output}
	onNotice={setPicked}
	onPlayed={() => open(null)}
        />
      )}
      {browsing && known && <NowStrip cover={cover} copy={copy} playing={state.playing} disabled={disabled} />}

      {look === 'cover' && (
        <>
          {art('mini-art')}
          <div className="mini-panel">
            <div className="mini-now">
              <span className="mini-cover">{cover && <img src={cover} alt="" />}</span>
              {copy}
              <button type="button" className="mini-ic" aria-label="좋아요" title="좋아요" aria-pressed={liked} disabled={!canLike} onClick={like.onSelect}><HeartIcon /></button>
              <MoreMenu items={[translation, fonts]} />
            </div>
            {seek}
            <div className="mini-row">
              {lyricsButton}
              {transport}
              {output}
            </div>
            {upNext}
          </div>
        </>
      )}
      {/* One place for both heights: a resize must not load the words again. */}
      {(look === 'lyrics' || look === 'strip') && words}
      {look === 'lyrics' && (
        <div className="mini-panel">
          {seek}
          <div className="mini-row">
            {lyricsButton}
            {transport}
            {output}
          </div>
        </div>
      )}
      {look === 'row' && (
        <>
          {art('mini-side')}
          <div className="mini-panel">
            {copy}
            <div className="mini-row">
              {transport}
              {lyricsButton}
            </div>
          </div>
        </>
      )}
      {look === 'strip' && (
        <div className="mini-over">
          {transport}
          {lyricsButton}
        </div>
      )}
      {known && look !== 'cover' && <Hairline elapsedMs={elapsedMs} durationMs={durationMs} />}

      {showFonts && (
        <div className="mini-fonts" ref={fontsRef} role="dialog" aria-label="가사 글꼴">
          <button type="button" className="mini-fonts-x" aria-label="글꼴 닫기" onClick={() => setFontsOpen(false)}><CloseIcon /></button>
          <LyricFontPicker />
        </div>
      )}

      <PlaybackOwnerBanner state={state} className="mini-say" />
      {picked && (
        <div className="mini-say" role="status">
          <span>{picked.message}</span>
          {picked.undo && <button type="button" onClick={() => void picked.undo?.().then(r => setPicked({ message: r.message, undo: null }))}>되돌리기</button>}
          {picked.openSpotify && <a href="spotify:">Spotify 열기</a>}
        </div>
      )}
      {!picked && error && <div className="mini-say" role="alert">{error}</div>}
    </main>
  )
}

// The desktop window has no native title bar, so a failed render keeps ours.
function failedWindow(line: ReactNode) {
  return (
    <main className="mini" data-look="list">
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
      <main className="mini" data-look="list">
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
