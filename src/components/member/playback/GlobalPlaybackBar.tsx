import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react'
import type { PlaybackSessionState } from '@lib/playback/session'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { openPlaybackLyrics } from './playbackEntryActions'
import { providerStore } from '@lib/playback/provider'
import { openYouTubeMapping } from '@lib/playback/youtubeEvents'
import { playbackSession } from '@lib/playback/session'
import { useDismissable } from '@lib/useDismissable'
import {
  PlaybackDevicePicker,
  PlaybackLikeControl,
  PlaybackModeControls,
  seekPlayback,
  setPlaybackMode,
  togglePlaybackLiked,
  useSeekControl,
} from './PlaybackControls'
import { canControlPlayback, GLOBAL_PLAYBACK_PANEL_ID, PlaybackIdentity, PlaybackTransport, usePlaybackViewModel } from './PlaybackPanel'

export { GLOBAL_PLAYBACK_PANEL_ID }

/** `session.ts` reports something sounding, whether queue-matched or external. */
function isSounding(state: PlaybackSessionState): boolean {
  return state.currentItemId != null || state.external != null
}

/** Something sounds, or a ▶ is starting one — the press is answered before it plays. */
export function isGlobalPlaybackBarVisible(state: PlaybackSessionState): boolean {
  return isSounding(state) || state.pendingItemId != null || state.pendingLabel != null
}

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches)
  useEffect(() => {
    const media = window.matchMedia(query)
    const update = () => setMatches(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [query])
  return matches
}

function formatTime(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms))
    return '—'
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

function QueueGlyph() {
  return (
    <svg width="17" height="17" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d="M2.5 4.5h9M2.5 9h9M2.5 13.5h6" strokeLinecap="round" />
      <path d="m12.5 11 3 2-3 2Z" fill="currentColor" stroke="none" />
    </svg>
  )
}

function CollapseGlyph() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d="M3.5 6.25 8 10.75l4.5-4.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function ExpandGlyph() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d="M3.5 9.75 8 5.25l4.5 4.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function VolumeGlyph({ percent }: { percent: number | null }) {
  return (
    <svg width="17" height="17" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d="M3 7h3l3-2.8v9.6L6 11H3Z" strokeLinejoin="round" />
      {percent !== 0 && <path d="M11.5 6.2a4 4 0 0 1 0 5.6" strokeLinecap="round" />}
      {(percent ?? 0) > 55 && <path d="M13.8 4a7 7 0 0 1 0 10" strokeLinecap="round" />}
    </svg>
  )
}

function NarrowVolume({ percent, onSet }: {
  percent: number | null
  onSet: (command: Parameters<typeof setPlaybackMode>[0]) => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useDismissable(open, () => setOpen(false), ref)
  if (percent == null)
    return null
  return (
    <div ref={ref} className="deck-volume-menu">
      <button
	type="button"
	className="deck-icon-button"
	aria-label="볼륨 조절"
	aria-expanded={open}
	title="볼륨"
	onClick={() => setOpen(value => !value)}
      >
        <VolumeGlyph percent={percent} />
      </button>
      {open && (
        <div className="deck-popover" role="group" aria-label="볼륨 조절">
          <PlaybackModeControls shuffle={null} repeat={null} volumePercent={percent} onSet={onSet} micro={false} />
        </div>
      )}
    </div>
  )
}

/**
 * OPS-project-stabilization Step 2A (finding A2). Nothing is known to be playing
 * because the read kept failing — not because nothing plays. Rendering nothing here
 * told the member the second thing. Shown only after the session's bounded retry
 * is spent and only for a failure asking again can fix, so a member without
 * Spotify connected never sees it. Same pill shape as the collapsed bar: it is
 * the player saying where it is, not a new surface.
 */
function DiscoveryFailedPill() {
  const [retrying, setRetrying] = useState(false)
  const retry = () => {
    setRetrying(true)
    void playbackSession.syncFromLive().finally(() => setRetrying(false))
  }
  return (
    <button
	type="button"
	className="global-playback-pill global-playback-pill-failed"
	onClick={retry}
	disabled={retrying}
	aria-busy={retrying}
	aria-label={retrying ? '재생 정보를 다시 확인하는 중' : '재생 정보를 불러오지 못했어요. 다시 시도'}
    >
      <span className="pbp-discovery-text">{retrying ? '확인하는 중…' : '불러오지 못했어요 · 다시 시도'}</span>
    </button>
  )
}

export interface GlobalPlaybackBarProps {
  playbackPanelOpen: boolean
  onOpenPlaybackPanel: () => void
}

export function GlobalPlaybackBar({ playbackPanelOpen, onOpenPlaybackPanel }: GlobalPlaybackBarProps) {
  const model = usePlaybackViewModel()
  const provider = useSyncExternalStore(providerStore.subscribe, providerStore.getSnapshot, providerStore.getServerSnapshot)
  const youtube = provider.provider === 'youtube'
  const mappingTrackId = youtube ? provider.trackId : model.current?.trackId
  const compactUtilities = useMediaQuery('(max-width: 1179px)')
  const visible = isGlobalPlaybackBarVisible(model.state)
  // The watch and the liked read are about what SOUNDS; a pending press is not that yet.
  const sounding = isSounding(model.state)
  // While pending, everything row-scoped (heart, 가사, YouTube, time, transport)
  // would act on the OLD track under the new title — so it is withheld until the
  // press resolves. `seekEnabled` already waits on `busy`, which pending implies.
  const pending = model.state.pendingItemId != null || model.state.pendingLabel != null
  const shownRow = pending ? model.pending : model.current
  const shownExternal = pending ? null : model.state.external
  const canControl = canControlPlayback(model.state)
  const durationMs = model.durationMs ?? 0
  const ratio = !pending && durationMs > 0 ? Math.min(1, Math.max(0, model.elapsedMs / durationMs)) : 0
  const [notice, setNotice] = useState<string | null>(null)
  useEffect(() => {
    setNotice(null)
  }, [youtube, model.state.currentItemId, model.state.external?.spotifyTrackId])
  const barRef = useRef<HTMLElement>(null)
  const dragRef = useRef({ active: false, moved: false, suppressClick: false })

  // Collapse is scoped to the current playing stretch, not remembered across
  // sessions or even across a stop/start — once nothing is sounding, the next
  // track always opens expanded again.
  const [collapsed, setCollapsed] = useState(false)
  const [entered, setEntered] = useState(false)
  useEffect(() => {
    if (!visible)
      setCollapsed(false)
  }, [visible])

  // Astro's ClientRouter wipes every attribute off <html> (style included) on
  // EVERY navigation (`swapRootAttributes`, stock and this site's own audio-
  // preserving override alike), so an imperative custom property set here is
  // silently gone right after the swap even though this island itself (and
  // `visible`/`mobile`/`collapsed`) never changed — nothing else ever re-applies
  // it. Redo the write on `astro:after-swap`, not just on the React deps that
  // normally drive it.
  useEffect(() => {
    const apply = () => {
      // Border-box measurement includes the actual reflow and safe-area padding.
      const value = visible && !collapsed ? `${Math.ceil(barRef.current?.getBoundingClientRect().height ?? 0)}px` : '0px'
      document.documentElement.style.setProperty('--global-player-h', value)
    }
    apply()
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(apply) : null
    if (barRef.current)
      observer?.observe(barRef.current)
    document.addEventListener('astro:after-swap', apply)
    return () => {
      observer?.disconnect()
      document.removeEventListener('astro:after-swap', apply)
      document.documentElement.style.setProperty('--global-player-h', '0px')
    }
  }, [visible, collapsed])

  // OPS-project-stabilization Step 2A (owner decision 2026-10-06, finding E): the bar
  // is the second surface that asks for the session's external watch. Before it, a
  // skip, seek or pause made on the phone reached the bar only at the next lifecycle
  // event or the old song's estimated end — the viewer alone was watched. The watch
  // stays the session's: one reader, quiet unless something changed, and the same
  // conditions (visible page, reader tab, not this tab's SDK device, Spotify).
  useEffect(() => {
    if (sounding && !youtube)
      return playbackSession.watchExternalPlayback()
  }, [sounding, youtube])

  useEffect(() => {
    if (!sounding || youtube)
      return
    const trackId = playbackSession.currentSpotifyTrackId()
    if (trackId)
      playbackSession.loadLiked(trackId)
  }, [model.state.currentItemId, model.state.external?.spotifyTrackId, sounding, youtube])

  const requestSeek = (ms: number) => {
    void seekPlayback(ms, setNotice)
  }
  const seekEnabled = canControl && model.state.capabilityTier === 'full' && !model.state.busy && durationMs > 0
  const seek = useSeekControl({
    enabled: seekEnabled,
    durationMs,
    elapsedMs: model.elapsedMs,
    onSeek: requestSeek,
  })
  const setMode = async (command: Parameters<typeof setPlaybackMode>[0]) => {
    await setPlaybackMode(command, setNotice)
  }
  const seekFromPointer = (clientX: number, element: HTMLElement) => {
    if (!seekEnabled)
      return
    const rect = element.getBoundingClientRect()
    if (rect.width > 0)
      requestSeek(Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)) * durationMs)
  }
  const onSeekPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!seekEnabled)
      return
    dragRef.current = { active: true, moved: false, suppressClick: false }
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }
  const onSeekPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active)
      return
    dragRef.current.moved = true
    seekFromPointer(event.clientX, event.currentTarget)
  }
  const onSeekPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active)
      return
    if (dragRef.current.moved) {
      seekFromPointer(event.clientX, event.currentTarget)
      dragRef.current.suppressClick = true
    }
    dragRef.current.active = false
  }

  // The slide up plays when the bar appears, and only then: ClientRouter moves this
  // island on every navigation, which would replay a CSS animation left on it.
  if (entered && (!visible || collapsed))
    setEntered(false)

  if (!visible)
    return model.state.discoveryFailed && !youtube ? <DiscoveryFailedPill /> : null

  if (collapsed) {
    return (
      <button
	type="button"
	className="global-playback-pill"
	onClick={() => setCollapsed(false)}
	aria-label="재생 바 펼치기"
	title="재생 바 펼치기"
      >
        <PlaybackIdentity row={shownRow} external={shownExternal} compact pending={pending} pendingTitle={model.state.pendingLabel} />
        <ExpandGlyph />
      </button>
    )
  }

  const progressStyle = { '--deck-progress': `${ratio * 100}%` } as CSSProperties
  const deviceName = model.state.external?.deviceName ?? model.state.device?.name ?? null
  const displayedNotice = notice ?? model.state.notice?.message

  return (
    <section
	ref={barRef}
	className={entered ? 'global-playback-bar' : 'global-playback-bar is-entering'}
	role="region"
	aria-label="재생 바"
	data-mobile-layout="three-group"
	style={progressStyle}
	onAnimationEnd={(event) => {
        if (event.target === event.currentTarget)
          setEntered(true)
      }}
    >
      <div className="global-playback-main">
        <div className="deck-identity-zone">
          <PlaybackIdentity row={shownRow} external={shownExternal} compact pending={pending} pendingTitle={model.state.pendingLabel} />
          {!youtube && !pending && (
<span className="deck-hit-target deck-like">
            <PlaybackLikeControl
	state={model.state.liked}
	onToggle={() => { void togglePlaybackLiked(setNotice) }}
	size={32}
            />
</span>
)}
        </div>

        <div className="deck-transport-zone">
          <div className="deck-transport-line">
            <span className="deck-hit-target deck-mode-set">
              <PlaybackModeControls shuffle={model.state.shuffle} repeat={null} volumePercent={null} onSet={setMode} micro={false} />
            </span>
            <PlaybackTransport state={model.state} canControl={canControl && !pending} />
            <span className="deck-hit-target deck-mode-set">
              <PlaybackModeControls shuffle={null} repeat={model.state.repeat} volumePercent={null} onSet={setMode} micro={false} />
            </span>
            {!compactUtilities && model.state.volumePercent != null && (
              <span className="deck-wide-volume">
                <PlaybackModeControls shuffle={null} repeat={null} volumePercent={model.state.volumePercent} onSet={setMode} micro={false} />
              </span>
            )}
          </div>
          <div className="deck-time-line">
            <span>{formatTime(pending ? null : model.elapsedMs)}</span>
            <div
	ref={seek.ref}
	className="deck-center-progress"
	role="slider"
	aria-label="재생 위치"
	aria-disabled={!seekEnabled}
	aria-valuemin={0}
	aria-valuemax={durationMs}
	aria-valuenow={pending ? 0 : Math.round(model.elapsedMs)}
	aria-valuetext={`${formatTime(pending ? null : model.elapsedMs)} / ${formatTime(pending ? null : model.durationMs)}`}
	tabIndex={seekEnabled ? 0 : -1}
	onClick={(event) => {
          if (dragRef.current.suppressClick) {
            dragRef.current.suppressClick = false
            return
          }
          seek.onClick?.(event)
        }}
	onKeyDown={seek.onKeyDown}
	onPointerDown={onSeekPointerDown}
	onPointerMove={onSeekPointerMove}
	onPointerUp={onSeekPointerUp}
	onPointerCancel={() => { dragRef.current.active = false }}
            >
        <i />
            </div>
            <span>{formatTime(pending ? null : model.durationMs)}</span>
          </div>
        </div>

        <div className="deck-utility-zone" role="group" aria-label="재생 도구">
          {!pending && <button type="button" className="deck-icon-button deck-lyrics-button" aria-label="현재 곡 가사 열기" onClick={() => openPlaybackLyrics(model.current, model.state)}>가사</button>}
          <button
	type="button"
	className="deck-icon-button"
	aria-label="대기열 열기"
	aria-expanded={playbackPanelOpen}
	aria-controls={GLOBAL_PLAYBACK_PANEL_ID}
	title="대기열"
	onClick={onOpenPlaybackPanel}
          >
            <QueueGlyph />
          </button>
          {!youtube && (
<div className="deck-device-picker">
            <PlaybackDevicePicker
	name={deviceName}
	devices={model.state.devices}
	activeDeviceId={model.state.activeDeviceId}
	onRefresh={playbackSession.refreshDevices}
	onTransfer={playbackSession.transferTo}
	onSwitched={() => setNotice(null)}
            />
</div>
)}
          {mappingTrackId && !pending && <button type="button" className="deck-icon-button deck-youtube-button" aria-label="YouTube 영상 고르기" onClick={() => openYouTubeMapping(mappingTrackId, provider.title ?? model.current?.title ?? '이 곡')}>YouTube</button>}
          {compactUtilities && <NarrowVolume percent={model.state.volumePercent} onSet={setMode} />}
          <button
	type="button"
	className="deck-icon-button deck-collapse-button"
	aria-label="재생 바 접기"
	title="재생 바 접기"
	onClick={() => setCollapsed(true)}
          >
            <CollapseGlyph />
          </button>
        </div>
      </div>
      {displayedNotice && <div className="deck-alert" role="status">{displayedNotice}</div>}
    </section>
  )
}

export default GlobalPlaybackBar
