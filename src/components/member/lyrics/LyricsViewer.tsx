// FEAT-lyrics-viewer Steps 2–3 + FEAT-lyrics-auto-progression Step 1 —
// full-screen lyrics viewer overlay.
//
// Renders the project-normalized segments from GET /api/lyrics/{id}
// (ARCH-lyrics-normalization-model contract) as an editorial reading surface:
// exactly one focused segment emphasized (serif, full contrast), neighbors
// de-emphasized, the rest recessed.
//
// Navigation: vertical swipe/drag, direct tap-to-focus (+ arrow keys / wheel
// as control equivalents). The dedicated prev/next rail was dropped; manual
// browsing stays available via swipe/keys/tap.
//
// The viewer does no LRC parsing and never falls back to raw text: rows the
// normalization model hasn't made consumable arrive as availability !== 'ok'
// and render an availability-aware empty state.
//
// Step 3 seeded a ONE-SHOT initial focus from the playback position handed in
// by the dynamic entry (`initialProgressMs`); a manual refresh control
// (`canRefresh`, dynamic entry only) re-reads the live playback moment — track
// change swaps segments, position-only change re-initializes focus, stopped
// playback shows "재생 중 아님" rather than substituting a recent track.
//
// FEAT-lyrics-auto-progression Step 1 REPEALS the prior manual-only non-goal:
// the one-shot seed is now a continuous **clock estimate**. On open (and on
// each re-sync) `readLivePlayback().progressMs` seeds `{ anchorMs, wallMs }`
// and `estimatedMs = anchorMs + (performance.now() - wallMs)` drives `focus`
// via `focusIndexForMs()`. The ↻ re-sync re-seeds the anchor. Plain-only
// (non-trackable) rows never run the estimate. No backend / polling / SDK
// coupling — the position source is still the existing one-shot REST read
// (D28 honored; since OPS-project-stabilization Step 2A the session's external
// watch is the one recorded exception, and it never re-anchors on agreement).
//
// FEAT-lyrics-sync-precision Step 1 removes the fixed lead by removing what it
// was hiding. `SYNC_LEAD_MS = 300` was never a latency correction: it
// cancelled the 250ms interval grain (+125ms mean, always late) and the
// `.lyv-line` 0.35s opacity ramp (+175ms perceived midpoint). Both are gone —
// the interval is replaced by ONE timer armed for the exact next `start_ms`
// (`nextBoundaryMs`), and the focus transition gained a 120ms attack against
// its unchanged 350ms release. What is left is the perceptual lead (80ms on
// `blur`, 20ms on `flat` — the flat wash snaps in colour and so has no attack
// midpoint to absorb; split 2026-08-02 on the owner's report that flat ran
// early),
// labelled as taste. Because the anchor lives in a ref, every anchor WRITE
// bumps `anchorSeq` to re-arm the scheduler — the old interval got that for
// free from its next tick.
//
// FEAT-lyrics-end-resync extends the clock estimate two ways:
// (1) Latency-anchored seeding — the anchor's wall instant is the moment the
//     playback position was actually READ (`readAtMs` from readLivePlayback),
//     not whenever the lyrics finished loading. Previously the entry-tap
//     position was paired with a post-`getLyrics()` performance.now(), so the
//     focus lagged by the whole read + lyrics-load latency. (This block also
//     described a `SYNC_LEAD_MS` bias "covering what can't be measured" —
//     that claim was disproved and the constant removed by
//     FEAT-lyrics-sync-precision, below; nothing now models Spotify-side
//     staleness or tick granularity, because neither is a term any more.)
// (2) End-of-track auto re-sync — the live entry now hands in `durationMs`;
//     when the estimate passes duration + END_GRACE_MS the viewer fires an
//     automatic `refresh()` (event-driven, not polling, so D28 still holds). Since
//     OPS-project-stabilization Step 2A that is a bounded burst on its own song
//     clock, not a one-shot inside the lyric scheduler — see `confirmEnd`. Next track playing → existing swap path shows its
//     lyrics; idle → the existing "지금 재생 중인 곡이 없어요" notice, view kept.
//     One burst per playhead seed (`endSynced` ref): a re-sync re-arms it only
//     when the fresh position sits meaningfully before the end; idle/failed
//     results and a player stuck reporting `playing` at ≈duration leave it
//     disarmed, so neither a stopped nor a wedged player is ever hammered.
//
// FEAT-lyrics-viewer-controls Step 1 replaces [자동|수동] with follow/suspend:
// browsing temporarily pauses the clock estimate without re-anchoring it, then
// snaps back to the live line after idle (un-dimmed browse window). A floating
// circular countdown shows the snap-back timer and returns immediately on tap
// (keeper decision 2026-07-20: behavior D kept, A's pill removed — its ring
// survives as the browse countdown). Explicit line taps still re-anchor.
//
// The screen itself is the lyrics-only design (owner, 2026-12-31): no 번역,
// 전체 가사, 다른 가사, refresh or ⚙ button. A missing translation is asked for on
// its own (useAutoTranslate), the position follows on its own, and the display
// settings live on /settings.
//
// ARCH-playback-authority-convergence Step 4 continues that lifecycle past
// 요청됨, which used to be where it stopped: the chip is a 확인 button, and
// `useLyricsDocument` — shared with `LyricsSheet` — re-reads the row on a
// visibility return and on a bounded burst, so a translation that finishes
// while this screen is open actually reaches it.
//
// FEAT-lyrics-auto-progression Step 2 is visual-only (album-blur backdrop +
// always-dark + large sans-serif typography); it lives in the `.lyv-*` CSS.
import type { ClockAnchor } from '@lib/clockEstimate'
import type { CSSProperties, KeyboardEvent, MouseEvent, ReactNode, PointerEvent as ReactPointerEvent, WheelEvent } from 'react'
import type { LyricsResponse, LyricsSegment } from './lyrics.api'
import type { QueueEntry, QueueResult } from './queue.api'
import type { LivePlayback } from './playback.api'
import type { JumpContext } from './queueJump'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { estimateMs } from '@lib/clockEstimate'
import { confirmTransport } from '@lib/playback/confirmTransport'
import { EPOCH_RESTART_MS, nonCoalescingBlocked, playbackSession } from '@lib/playback/session'
import { providerStore } from '@lib/playback/provider'
import { cachedUri, resolveUri } from '@lib/playback/uris'
import { canControlPlayback } from '@lib/playback/ownership'
import { PlaybackOwnerBanner } from '../playback/PlaybackOwnerBanner'
import { MYBLOG_PLAYBACK_CHANGED } from '@lib/spotifyPlayback'
import { useDismissable } from '@lib/useDismissable'
import { useScrollLock } from '@lib/useScrollLock'
import { ArtistNames } from '../NowPlaying'
import { readLivePlayback } from './playback.api'
import { readQueue } from './queue.api'
import { useLyricsDocument } from './useLyricsDocument'
import { loadLyricFonts, useLyricFont } from './lyricFont'
import { LyricsLine, readShowTranslation, readViewerStyle } from './LyricsLine'
import { sentenceSpans } from './sentenceSpans'
import { useAutoTranslate, useBriefly } from './useAutoTranslate'
import type { ReportOutcome } from './lyricsReport.api'
import { reportLyrics } from './lyricsReport.api'

/** Vertical drag distance (px) that advances the focus by one segment. */
const DRAG_STEP = 56
/** Accumulated wheel delta (px) that advances the focus by one segment. */
const WHEEL_STEP = 80
/**
 * FEAT-lyrics-sync-precision Step 1 — the ONLY constant left on the estimate,
 * and it is TASTE, not latency. A line flipping a touch before its first
 * syllable reads as "in sync" because you need a beat to find it with your
 * eyes; flipping exactly on the syllable reads as late.
 *
 * It replaces `SYNC_LEAD_MS = 300`, which was never a latency correction: it
 * cancelled the 250ms polling grain (+125ms mean) and the `.lyv-line` 0.35s
 * opacity ramp (+175ms perceived midpoint) — 125 + 175 ≈ 300. Both are now
 * removed at their source (boundary-scheduled focus below; fast-attack
 * transition in `.lyv-line.is-focus`), so deleting the constant outright would
 * have made the viewer read LATER than it did.
 *
 * **It is TWO numbers, because the two styles announce "now" differently**
 * (owner report 2026-08-02: on `flat` the lyrics run early). `blur` carries
 * "now" in OPACITY, so the line rises over the 120ms attack and is perceived
 * at roughly its ~60ms midpoint; `flat` carries "now" in COLOR, which snaps
 * with no ramp at all (`layout.css` — deliberate, it is the Apple-Music look
 * the owner asked for). Step 1 computed 80 as "~60ms attack midpoint + ~20ms
 * deliberate lead" and then applied it to both, so on `flat` the 60ms credit
 * does not exist and the whole 80ms lands as lead. Only the number is wrong
 * there, not the look — so the number, not the look, is what changes.
 *
 * Tune here if the feel drifts. Each is one number and means one thing.
 */
const BLUR_LEAD_MS = 80
const FLAT_LEAD_MS = 20

/** Exported for the sync tests — the whole of the style/lead relationship. */
export function leadMsForStyle(style: 'blur' | 'flat'): number {
  return style === 'flat' ? FLAT_LEAD_MS : BLUR_LEAD_MS
}
/**
 * How far past `durationMs` the estimate must run before the end-of-track auto
 * re-sync fires (FEAT-lyrics-end-resync). Gives Spotify a beat to actually
 * advance to the next item so the one-shot read lands on it, and absorbs
 * estimate drift near the boundary.
 */
const END_GRACE_MS = 1500
/**
 * OPS-project-stabilization Step 2A (finding C) — the end-of-track read is a bounded
 * burst, not a one-shot. At a natural boundary Spotify can still answer with the
 * track that just ended, with `unavailable`, or with a transitional `idle` for a beat
 * before it names the next one; a single read that lands there used to leave the
 * viewer on the old song with nothing left to ask again. Same budget and settle rule
 * as the session's own `confirmCompletion()` — including that `idle` is not an answer
 * until the budget is spent — and the repeat-one threshold is the session's own
 * `EPOCH_RESTART_MS`, so the two cannot drift apart.
 * Still not polling (D28): it runs once per track end and stops on the first answer.
 */
const END_CONFIRM_TRIES = 4
const END_CONFIRM_GAP_MS = 500
/** Idle snap-back delay for the un-dimmed browse window. */
const BROWSE_IDLE_MS = 3000
/** On a phone the skip and queue buttons leave this long after the last touch. */
const CONTROLS_HIDE_MS = 3000
/** How long a passing sentence stays where the artist name is. */
const NOTE_MS = 4000
/** The two-column layout (lyricsViewer.css). Its controls are always shown. */
const WIDE_QUERY = '(min-width: 1024px) and (min-height: 600px)'
const NOTHING_PLAYING = '재생 중인 곡이 없어요'
/** The lyric lines' own Korean font; the site loads Plex for Latin only. */
const VIEWER_KO_FONT = { family: 'viewer-default-ko', label: '', note: '', css: 'IBM+Plex+Sans+KR:wght@500;600' }
/**
 * Minimum spacing between event-driven re-anchor reads (FEAT-lyrics-sync-
 * precision Step 2). A floor, NOT a cadence — nothing schedules a read, this
 * only stops a burst of events (tab flicking, a rapid ⏭⏭⏭) from turning into a
 * request storm. D28 still holds: no timer polls playback state.
 */
const EVENT_RESYNC_FLOOR_MS = 1500

/**
 * ARCH-playback-authority-convergence Step 1 deleted three constants that used to
 * live here — `JUMP_CONFIRM_TRIES`, `JUMP_CONFIRM_GAP_MS` and `PLAY_STATE_GUARD_MS`
 * — along with the refs they governed (`awaitingTrack`, `awaitingChangeFrom`,
 * `awaitingPlayState`), `confirmSkip`, `confirmJump`, `commandBusy` and
 * `transportDead`.
 *
 * They all existed for ONE reason: this component issued Spotify transport
 * commands itself, behind `playbackSession`'s back, and therefore had to track
 * Spotify Connect's ack→apply lag on its own — a second playback state machine
 * racing the first. It is now a consumer. Every mutation goes through the session,
 * which owns the confirmation burst, the `localWriteSeq` discard rule and the
 * ownership gate, so there is nothing left here to guard.
 *
 * The bugs that went with them: transport that ignored multi-tab ownership
 * entirely, and a jump whose confirmation failure left the viewer showing a track
 * Spotify was not playing, permanently.
 */

/**
 * What triggered a re-anchor (FEAT-lyrics-sync-precision Step 2). Recorded with
 * the residual so the accuracy series can be read per trigger — a `visibility`
 * residual means something happened off-tab, a `command` residual is our own
 * transport round-trip, a `manual` one is the owner noticing drift. `session`
 * (ARCH-entity-interaction-domain-audit Step 3c) means `playbackSession` had a
 * fresher anchor for this same track and the viewer adopted it without a read
 * of its own.
 */
type ResyncSource = 'manual' | 'command' | 'visibility' | 'end' | 'session'

/**
 * What one `refresh()` call came back with: the read itself, `superseded` when the
 * session already holds something fresher than this read could have said, or
 * `queued` when a read was already in flight and this one was folded into its
 * trailing catch-up.
 */
type RefreshOutcome = LivePlayback | 'superseded' | 'queued'

/**
 * The segment a playback moment maps to: the last segment whose `start_ms` is
 * at or before `ms` (synced rows only — plain rows carry no timestamps and are
 * never position-initialized).
 */
export function focusIndexForMs(segs: LyricsSegment[], ms: number): number {
  let idx = 0
  for (let i = 0; i < segs.length; i++) {
    const start = segs[i].start_ms
    if (start != null && start <= ms)
      idx = i
  }
  return idx
}

/**
 * The next timed segment start strictly after `ms`, or null when `ms` is past
 * the last one (FEAT-lyrics-sync-precision Step 1). This is what the focus
 * scheduler wakes on, so untimed segments (`start_ms == null`, mixed rows) are
 * skipped — they are never estimate-selectable focus targets either.
 */
export function nextBoundaryMs(segs: LyricsSegment[], ms: number): number | null {
  for (let i = 0; i < segs.length; i++) {
    const start = segs[i].start_ms
    if (start != null && start > ms)
      return start
  }
  return null
}

/** Reuse the session's local provider observation; a lyrics refresh never selects a device. */
async function readYouTubeLyricsPlayback(): Promise<LivePlayback> {
  const provider = providerStore.getSnapshot()
  if (!provider.trackId)
    return { state: 'idle' }
  const cached = cachedUri(provider.trackId)
  const uri = cached === undefined ? await resolveUri(provider.trackId) : cached
  const latest = providerStore.getSnapshot()
  if (latest !== provider)
    return { state: 'unavailable' }
  await playbackSession.syncFromLive()
  const live = playbackSession.getSnapshot()
  if (!uri?.startsWith('spotify:track:'))
    return { state: 'unavailable' }
  return {
    state: live.playing ? 'playing' : 'paused',
    trackId: uri.slice('spotify:track:'.length),
    progressMs: live.anchor?.ms ?? null,
    readAtMs: live.anchor?.wallMs ?? performance.now(),
    durationMs: live.durationMs,
    track: live.external?.title ?? provider.title,
    artist: live.external?.artist ?? null,
    artists: [],
    album: null,
    albumSpotifyId: null,
    albumCoverUrl: live.external?.albumCoverUrl ?? null,
    deviceName: 'YouTube',
    deviceId: null,
    shuffle: null,
    repeat: null,
    volumePercent: null,
    contextUri: null,
    contextType: null,
  }
}

function icon(size: number, children: ReactNode, strokeWidth = 1.8, fill = 'none') {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={fill} stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  )
}
const ICON_CLOSE = icon(24, <path d="M6 6l12 12M18 6L6 18" />)
const ICON_BACK = icon(24, <path d="M15 5l-7 7 7 7" />)
const ICON_UP = icon(18, <path d="M12 19V5M6 11l6-6 6 6" />, 2.2)
const ICON_PAUSE = icon(36, <path d="M8.5 5.5v13M15.5 5.5v13" />, 3)
const ICON_PLAY = icon(36, <path d="M8 5.5v13l11-6.5z" />, 1.8, 'currentColor')
const PREV_PATHS = (
  <>
    <path d="M18 6v12l-9-6z" />
    <path d="M6 6v12" fill="none" />
  </>
)
const NEXT_PATHS = (
  <>
    <path d="M6 6v12l9-6z" />
    <path d="M18 6v12" fill="none" />
  </>
)
const QUEUE_PATHS = (
  <>
    <path d="M4 6h16M4 12h10M4 18h10" />
    <path d="M18 12v6.5l4-3.2z" fill="currentColor" />
  </>
)
const ICON_PREV = icon(28, PREV_PATHS, 1.8, 'currentColor')
const ICON_NEXT = icon(28, NEXT_PATHS, 1.8, 'currentColor')
const ICON_QUEUE = icon(24, QUEUE_PATHS)

// Step 3b confirmation lines. `error` keeps the button (as 다시 신고) next to its line.
const REPORT_TEXT: Record<ReportOutcome, string> = {
  reported: '신고했어요. 확인할게요',
  already_reported: '이미 신고한 가사예요',
  limit: '오늘은 더 신고할 수 없어요',
  error: '신고를 보내지 못했어요',
}

export function LyricsViewer({ spotifyTrackId, initialProgressMs = null, initialProgressAtMs = null, initialDurationMs = null, initialAlbumCoverUrl = null, initialTrack = null, initialArtist = null, initialArtists = [], canRefresh = false, onClose }: {
  spotifyTrackId: string
  /** One-shot playback position from the dynamic entry; seeds the initial focus and continuous clock anchor. */
  initialProgressMs?: number | null
  /** Wall instant (performance.now() timeline) `initialProgressMs` was read at — anchors the estimate at read time, not load time. */
  initialProgressAtMs?: number | null
  /** Track length from the dynamic entry's live read; enables end-of-track auto re-sync. */
  initialDurationMs?: number | null
  /** Album cover URL from the dynamic entry; backs the Spotify-style blur backdrop (Step 2). Re-sync refreshes it. */
  initialAlbumCoverUrl?: string | null
  /** Track title / artist from the dynamic entry's live read (display only — the debug/static entries have none and hide the block). Re-sync refreshes them. */
  initialTrack?: string | null
  initialArtist?: string | null
  /** Spotify artist ids/names from the live read; resolvable ids link to artist hubs. Re-sync refreshes them. */
  initialArtists?: Array<{ id: string, name: string }>
  /** Show the manual-refresh control (dynamic entry only — the debug entry has no playback binding). */
  canRefresh?: boolean
  onClose: () => void
}) {
  // Track id is internal state (seeded from the prop) so a manual refresh can
  // swap tracks in place; the caller's key still remounts on a fresh open.
  const [trackId, setTrackId] = useState(spotifyTrackId)
  // ARCH-playback-authority-convergence Step 4 (G4) — the read, the phase, the
  // translation row and the 번역 default are the SHARED document lifecycle now;
  // this component owns only what is its own (focus, the clock anchor, browse,
  // display style, the queue view). `LyricsSheet` reads the same hook.
  // Per-load seeding, held in a latest-ref (same pattern as `refreshRef`) so the
  // hook can call it while everything it touches is still declared further down.
  const seedFromLoad = useRef<(data: LyricsResponse) => void>(() => {})
  const doc = useLyricsDocument(trackId, { onLoaded: data => seedFromLoad.current(data) })
  const { phase, segs, n, emptyText } = doc
  // The 번역 함께 보기 setting (/settings), read once per open.
  const [wantsKo] = useState(readShowTranslation)
  const showKo = doc.showKo && wantsKo
  const translationNote = useAutoTranslate(doc, trackId, wantsKo)
  const [focus, setFocus] = useState(0)
  // Album cover for the blur backdrop (FEAT-lyrics-auto-progression Step 2).
  // Visual-only state: seeded from the entry prop, refreshed alongside each
  // re-sync's readLivePlayback(). The dynamic entry passes it; the static/debug
  // entries have no cover and fall back to the neutral dark background.
  const [coverUrl, setCoverUrl] = useState<string | null>(initialAlbumCoverUrl)
  // Track title/artist for the header (live entry only; refreshed per re-sync).
  const [meta, setMeta] = useState<{ track: string | null, artist: string | null, artists: Array<{ id: string, name: string }> }>({ track: initialTrack, artist: initialArtist, artists: initialArtists })
  // Backdrop style, chosen on /settings: 'flat' (또렷하게, the default) or 'blur'.
  const [lyvStyle] = useState(readViewerStyle)
  const { face, loaded: fontLoaded } = useLyricFont('viewer')
  useEffect(() => loadLyricFonts([VIEWER_KO_FONT]), [])
  // Both styles change colour at once, with no ramp to lead into.
  const leadMs = leadMsForStyle('flat')
  const panelRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const segRefs = useRef<(HTMLButtonElement | null)[]>([])
  // False until the current track's list has been positioned once — the first
  // centering after (re)load is instant, everything after animates.
  const positionedRef = useRef(false)
  useDismissable(true, onClose, panelRef, { inertBackground: true })
  // Freeze the page behind the viewer (it can open over the album-detail modal).
  useScrollLock()

  // Whether the row carries timestamps auto-advance can consume. Computed from
  // the loaded phase; plain-only rows (trackable === false) are manual-only.
  const trackable = phase.k === 'ready' && phase.data.availability === 'ok' && phase.data.trackable
  const hasLines = phase.k === 'ready' && phase.data.availability === 'ok' && n > 0
  // Replaced when a translation (and with it the sentence marks) arrives.
  const lyricsData = phase.k === 'ready' ? phase.data : null
  // FEAT-lyrics-match-correction Step 3b: a one-tap "가사가 틀려요". It records a
  // report and never changes the lyrics; the owner reports too, and picks other
  // lyrics on the admin report screen.
  // Per track: reset on a track swap. `reportFor` drops a reply that lands after a swap.
  const [report, setReport] = useState<'idle' | 'sending' | ReportOutcome>('idle')
  const reportFor = useRef(trackId)
  useEffect(() => {
    setReport('idle')
    reportFor.current = trackId
  }, [trackId])
  const sendReport = useCallback(() => {
    const target = trackId
    setReport('sending')
    void reportLyrics(target).then((outcome) => {
      if (reportFor.current === target)
        setReport(outcome)
    })
  }, [trackId])

  // ── Queue screen (FEAT-lyrics-viewer-playback Step 2) ────────────────────
  // A VIEW swap, not an overlay: the queue replaces the panel body while the
  // head and the transport bar stay put. The viewer's vertical drag already
  // means "browse lyrics lines", so a sheet sliding over the lines would put
  // two scroll surfaces under one gesture (owner pick 2026-08-01). Swapping
  // the body keeps exactly one scrollable thing on screen at a time.
  //
  // The lyrics clock keeps running underneath — `focus` is derived state, not
  // something the unmounted list owns — so returning lands on the right line
  // with no re-read.
  const [view, setView] = useState<'lyrics' | 'queue'>('lyrics')
  const [queue, setQueue] = useState<{ k: 'loading' } | { k: 'ready', data: QueueResult }>({ k: 'loading' })
  // FEAT-lyrics-viewer-playback Step 3 — the playback context, the one thing a
  // jump needs that the queue endpoint does not report. Read alongside the
  // queue rather than at tap time so the tap costs exactly one round trip.
  const [context, setContext] = useState<JumpContext | null>(null)
  // Which row is mid-jump, for the row's own busy state. `commandBusy` already
  // guards concurrency; this is only what the member sees.
  const [jumpingIndex, setJumpingIndex] = useState<number | null>(null)
  // Bumped by 다시 시도 — the read is keyed on it so a retry is a re-run of the
  // same effect rather than a second, separately-cancelled fetch path.
  const [queueSeq, setQueueSeq] = useState(0)
  const queueRef = useRef<HTMLDivElement>(null)
  const backToLyrics = useCallback(() => setView('lyrics'), [])
  // Nested dismissable, same idiom as the settings popover: this pushes onto
  // the shared stack ABOVE the viewer's own entry, so ESC on the queue returns
  // to the lyrics and only the next ESC closes the viewer.
  useDismissable(view === 'queue', backToLyrics, queueRef, { trapFocus: false, autoFocus: false })
  // One read when the screen opens; one more if the track changes while it is
  // open (a ⏭ from the bar below re-queues everything). No interval — D28.
  useEffect(() => {
    if (view !== 'queue')
      return
    let live = true
    setQueue({ k: 'loading' })
    // No mid-jump guard any more: `trackId` only moves once `playbackSession` has
    // CONFIRMED the change (or a live read has), so this effect can never fire on
    // an optimistic identity Spotify has not applied yet. That guard — and the
    // `queueSeq` bump that used to release it — went with `confirmJump`.
    void Promise.all([readQueue(), readLivePlayback()]).then(([q, p]) => {
      if (!live)
        return
      setQueue({ k: 'ready', data: q })
      // Context only. This read deliberately does NOT touch the anchor, the
      // focus or `playing` — `refresh()` owns those, and re-seeding the clock
      // from an incidental read would fight it.
      if (p.state === 'playing' || p.state === 'paused')
        setContext(p.contextUri ? { uri: p.contextUri, type: p.contextType ?? '' } : null)
      else if (p.state === 'idle')
        setContext(null)
      // 'unavailable' → keep what we knew. A failed read is not evidence the
      // context is gone, and guessing null would drop us to the fallback link
      // for no reason.
    })
    return () => {
      live = false
    }
  }, [view, trackId, queueSeq])

  // ARCH-entity-interaction-domain-audit Step 3c — a live subscription to the
  // playback session, so this viewer can adopt its anchor when the session
  // confirms it is describing the SAME track (see the effect below). Read
  // unconditionally; the debug/static entries simply never match anything
  // (`trackId` there is not a track the session's queue or external read would
  // ever name), so the subscription is harmless dead weight for them rather
  // than something worth gating behind `canRefresh`.
  const sessionState = useSyncExternalStore(playbackSession.subscribe, playbackSession.getSnapshot, playbackSession.getServerSnapshot)
  const providerState = useSyncExternalStore(providerStore.subscribe, providerStore.getSnapshot, providerStore.getServerSnapshot)

  // Clock-estimate anchor (shared idiom in @lib/clockEstimate since
  // member-player Step 3): position `ms` captured at wall instant `wallMs`.
  // Seeded on open (from initialProgressMs) and on each re-sync. `null` until a
  // position is available — follow with a null anchor simply doesn't advance.
  const anchor = useRef<ClockAnchor | null>(null)
  // FEAT-lyrics-sync-precision Step 1: the anchor is a ref, so writing it does
  // not re-render — the old 250ms interval simply picked the new value up on
  // its next tick. The boundary scheduler has no next tick, so every anchor
  // WRITE must re-arm it. This counter is that signal (a scheduler dep).
  // Clears are deliberately NOT counted: an anchor is only ever cleared
  // alongside a phase change, which re-runs the scheduler through `segs`.
  const [anchorSeq, setAnchorSeq] = useState(0)
  const setAnchor = (next: ClockAnchor) => {
    anchor.current = next
    setAnchorSeq(k => k + 1)
  }

  // FEAT-lyrics-sync-precision Step 2 — is playback actually running? Until
  // now the viewer had no pause concept at all (unlike NowPlaying, which
  // passes `!paused` to `useClockEstimate`), so a 30s pause left the estimate
  // 30s ahead until something else happened to fire.
  //
  // E5 (ARCH-playback-authority-convergence Step 3): it used to be seeded `true`
  // on the premise that "the live entry only exists while a track is playing".
  // That premise is false — 가사 is a button on a PAUSED Global Player too, and
  // opening it from there showed ⏸ and ran the scheduler over silence.
  //
  // The fix is NOT another field on `OpenLiveLyricsDetail`. The session already
  // holds the answer and is the RFC's single writer of playback truth, so the
  // seed reads its snapshot: growing the event would put a second copy of the
  // play state on the wire, which is the thing this RFC exists to stop. Static and
  // debug entries (`!canRefresh`) have no relationship to the session and keep the
  // old optimistic seed.
  const [playing, setPlaying] = useState(() => (canRefresh ? playbackSession.getSnapshot().playing : true))

  /**
   * The accuracy series (FEAT-lyrics-sync-precision Step 2). Every event-driven
   * re-anchor on the SAME track yields "where we thought we were" minus "where
   * we actually were" — the system grading itself, for free, in real use.
   *
   * Nothing consumes it yet; the RFC deliberately dropped live staleness
   * correction so that acting on this later needs data, not a rewrite. A large
   * value after a pause is not an error, it is the pause being measured.
   *
   * `readState` (OQ4) is what the read itself said, not our `playing` flag. The
   * two differ exactly when a sample is confounded: `estimateMs` ages an anchor
   * by wall time with no notion of pause, so a residual measured against a held
   * player carries the elapsed round-trip inside it. Recording the state the
   * sample was taken in is what lets a later consumer separate "our clock drifted"
   * from "the player was not running" — without it the `'command'` series OQ4 just
   * opened would arrive already unreadable.
   *
   * Only same-track reads reach here, and that is correct rather than a gap: a
   * residual is predicted-minus-actual position, and a track change destroys the
   * prediction. ⏭/⏮ have nothing to measure, not a lost measurement.
   */
  const logResidual = (source: ResyncSource, progressMs: number | null, readAtMs: number, readState: 'playing' | 'paused') => {
    const a = anchor.current
    if (!a || progressMs == null)
      return
    const predicted = estimateMs(a, readAtMs) + leadMs
    // eslint-disable-next-line no-console -- the measurement channel; prod Lambda-side logging does not apply to the browser
    console.debug('[lyrics-sync] residual', { source, residualMs: Math.round(predicted - progressMs), predictedMs: Math.round(predicted), actualMs: progressMs, playing, readState })
  }

  // Follow/suspend (FEAT-lyrics-viewer-controls Step 1): trackable rows follow
  // the estimate by default. Browse input pauses that loop only while a live
  // anchor exists; plain/no-seed rows retain today's unrestricted manual nav.
  const [suspended, setSuspended] = useState(false)
  const suspendTimer = useRef<number | null>(null)

  const clearSuspendTimer = () => {
    if (suspendTimer.current == null)
      return
    window.clearTimeout(suspendTimer.current)
    suspendTimer.current = null
  }

  // Return to the CURRENT estimated line without changing the anchor. Browse
  // navigation deliberately never re-anchors: otherwise its temporary focus
  // would erase the playback position this return needs to recover.
  const returnToFollow = () => {
    clearSuspendTimer()
    const a = anchor.current
    if (a && n > 0)
      setFocus(focusIndexForMs(segs, estimateMs(a) + leadMs))
    setSuspended(false)
  }

  // PAUSED BROWSE, the other half (Step 3). `armSuspend` refuses to set a timer
  // while the music is stopped, so something has to end the browse when the music
  // comes back — and that something is `applyAnchor`, which already exits the
  // browse whenever it lands with `isPlaying`. A resume IS a re-anchor: the play
  // state and the fresh position arrive on the same session patch.
  //
  // A separate false→true edge effect was written here first and then REMOVED. It
  // could not be reached except when a resume carried a null position, and on that
  // path it would have snapped the reader to an anchor gone stale by the length of
  // the pause — a worse answer than leaving the browse alone. Two mechanisms for
  // one rule, one of them untestable and wrong where it applied.
  const armSuspend = () => {
    // With no trackable clock seed there is no live position to return to, so
    // navigation remains free and no suspend UI/timer is created.
    if (!trackable || anchor.current == null)
      return
    clearSuspendTimer()
    setSuspended(true)
    // PAUSED BROWSE (ARCH-playback-authority-convergence Step 3). No idle timer
    // while the music is stopped. The 3s snap-back is a courtesy for a member who
    // scrolled ahead of a RUNNING track and stopped touching it — it returns them
    // to where the song now is. With the player paused the song is not anywhere
    // new, so the timer only yanks the reader off the line they were reading, over
    // and over, for as long as they keep the viewer open. Follow resumes on ↩ or
    // when playback resumes (the effect below), never on a timer over silence.
    if (!playing)
      return
    suspendTimer.current = window.setTimeout(returnToFollow, BROWSE_IDLE_MS)
  }

  // Track length for end-of-track detection (FEAT-lyrics-end-resync). Seeded
  // by the dynamic entry, refreshed from every successful live read; null for
  // static/debug entries — no duration, no end detection.
  const [durationMs, setDurationMs] = useState<number | null>(initialDurationMs)

  // One-shot-per-seed guard for the end-of-track auto re-sync: armed (false)
  // whenever a fresh position seeds the anchor, disarmed (true) the moment the
  // auto re-sync fires. An idle/failed re-sync never re-arms it, so a stopped
  // player gets exactly one automatic read.
  const endSynced = useRef(false)

  /**
   * OPS-project-stabilization Step 2A (finding C) — where the SONG is, kept apart
   * from where the LYRICS are.
   *
   * End detection used to live inside the lyric-line scheduler and read its anchor.
   * That scheduler stands down for plain, missing, loading or failed lyrics, while
   * the member browses, and — since the anchor is only ever seeded for timed rows —
   * whenever the song simply had no timestamps. Each of those silently switched off
   * the one thing that notices the song ended, so a song without synced lyrics
   * stayed "current" for as long as the viewer was open. This clock is fed by every
   * live position the viewer receives, whatever the lyrics are doing.
   */
  const playhead = useRef<ClockAnchor | null>(
    initialProgressMs != null ? { ms: initialProgressMs, wallMs: initialProgressAtMs ?? performance.now() } : null,
  )
  const [playheadSeq, setPlayheadSeq] = useState(0)
  /**
   * `durationMs` is passed rather than read from state for the same reason
   * `applyAnchor` takes `isPlaying`: every caller sets the duration in the same
   * breath, and the closure would still hold the previous track's length.
   */
  const setPlayhead = (progressMs: number | null, readAtMs: number | undefined, duration: number | null) => {
    if (progressMs == null)
      return
    const next = { ms: progressMs, wallMs: readAtMs ?? performance.now() }
    // Latest observation wins. The adoption effect re-runs on every session patch
    // and hands the same anchor back each time; applying it again would re-arm a
    // spent end burst, and applying an OLDER one would move the song clock back.
    if (playhead.current && next.wallMs <= playhead.current.wallMs)
      return
    playhead.current = next
    // Re-arm end detection only when the fresh position sits meaningfully before
    // the end. A same-track read still pinned inside the grace window (a player
    // stuck reporting `playing` at ≈duration) leaves it spent — the burst already
    // had its budget; manual ↻ remains.
    if (duration == null || progressMs < duration - END_GRACE_MS)
      endSynced.current = false
    setPlayheadSeq(k => k + 1)
  }

  /**
   * OPS-project-stabilization Step 2A (finding B) — the newest song this viewer has
   * SEEN with its own read, and when. The adoption effect refuses a session
   * identity older than this: a shared snapshot still naming A must not overwrite a
   * fresher observation of B. That is the A → B → A rollback, and it survives in a
   * mirror tab even after `observeLive()`, because a mirror may not adopt.
   */
  const observed = useRef<{ trackId: string, readAtMs: number } | null>(null)
  /**
   * The song whose end this viewer handed to the session's own burst. If that burst
   * ends in a genuine stop, the session clears its identity rather than naming a new
   * one — which the adoption effect would otherwise ignore, leaving this viewer
   * presenting the finished song as playing. Review caught it (2026-09-30).
   */
  const deferredEnd = useRef<string | null>(null)

  // Re-seed the anchor from a fresh playback position and (re)compute the
  // focus from it. Centralizes the "position → anchor + focus" step used by
  // same-track re-sync. `readAtMs` is the wall instant the
  // position was read (defaults to now for callers without one).
  /**
   * `isPlaying` is passed rather than read from the `playing` state because both
   * call sites `setPlaying(...)` immediately before calling this, and the closure
   * here would still hold the value from before that press.
   */
  const applyAnchor = (progressMs: number | null, readAtMs: number | undefined, isPlaying: boolean) => {
    if (progressMs == null)
      return
    const next: ClockAnchor = { ms: progressMs, wallMs: readAtMs ?? performance.now() }
    setAnchor(next)
    // PAUSED BROWSE (ARCH-playback-authority-convergence Step 3). While the music
    // is stopped AND the member is browsing, a re-anchor updates where the player
    // is held and nothing more.
    //
    // This half is easy to miss and undoes the other one completely: dropping the
    // 3s idle timer stops the browse ending on a timer, but every visibility
    // return and every `MYBLOG_PLAYBACK_CHANGED` reconcile lands here, and this
    // function exited the browse unconditionally. So the reader was still yanked
    // off their line — just on someone else's schedule instead of a timer's.
    // The RFC names exactly two triggers that resume follow: ↩, and playback
    // resuming. A re-anchor is neither.
    //
    // `suspended` is load-bearing in that condition, and review caught it missing:
    // gating on `!isPlaying` alone also skipped `setFocus`, and the follow
    // scheduler bails while paused, so NOTHING recomputed the line. A manual ↻ on
    // a paused track — the case the caller's own comment calls "the frozen line is
    // exact rather than guessed" — became a visual no-op.
    if (!isPlaying && suspended) {
      // Kill a countdown armed while the music WAS running, though. `armSuspend`
      // refuses to start one while paused, but a browse begun a second before the
      // pause already has one, and it would fire the snap-back over silence.
      clearSuspendTimer()
      return
    }
    clearSuspendTimer()
    setSuspended(false)
    if (n > 0)
      setFocus(focusIndexForMs(segs, estimateMs(next) + leadMs))
  }

  // One-shot initial-focus seed (position + the wall instant it was read at):
  // consumed exactly once by the next load (open with position, or a refresh
  // that swapped tracks), then cleared.
  const pendingSeed = useRef<ClockAnchor | null>(
    initialProgressMs != null ? { ms: initialProgressMs, wallMs: initialProgressAtMs ?? performance.now() } : null,
  )

  // The seed is consumed by the load it was read for, IN THE SAME BATCH as the
  // `ready` phase — exactly where this ran while the fetch lived in this
  // component. Seeding from an effect on `phase` instead puts the anchor one
  // commit behind the lyrics: the list paints focused on line 1 with no anchor,
  // and anything the member does in that window is overwritten by the seed
  // landing behind it. An existing browse regression stepped the focus in that
  // window and caught it.
  //
  // Seeds BOTH the initial focus and the continuous clock anchor, from the
  // position and the wall instant it was READ at — so the lyrics load that just
  // finished does not eat into sync. Without timestamps (plain rows) there is
  // nothing to anchor and follow simply won't advance.
  useEffect(() => {
    seedFromLoad.current = (data) => {
      const seed = pendingSeed.current
      pendingSeed.current = null
      if (seed != null && data.availability === 'ok' && data.trackable && data.segments?.length) {
        setAnchor(seed)
        setFocus(focusIndexForMs(data.segments, seed.ms + leadMs + (performance.now() - seed.wallMs)))
      }
    }
  })

  // Translation lifecycle (FEAT-lyrics-translation Step 4). The read carries
  // the row state, and `useLyricsDocument` owns it from Step 4 on — including
  // the 요청됨 override and the 번역 default, which `LyricsSheet` used to
  // reimplement line for line. The toggle interleaves text_ko under each line;
  // the focus/nav unit stays the original segment, so nav logic is untouched.

  // What is left of the old load effect: this SCREEN's per-load reset. It is
  // keyed on exactly what the hook loads on, so the reset and the `loading`
  // phase still land in one commit — the hook's effect is declared first (it is
  // the `doc` call at the top of this component), so the order is unchanged.
  useEffect(() => {
    clearSuspendTimer()
    setSuspended(false)
    setFocus(0)
    anchor.current = null
    segRefs.current = []
  }, [trackId, doc.reloadSeq])

  // The suspend timer is the only delayed work added by Step 1; never leave it
  // alive after the full-screen viewer unmounts.
  useEffect(() => () => clearSuspendTimer(), [])

  // Manual refresh / re-sync (dynamic entry only): ONE live playback read per
  // tap. Track changed → swap segments (the load effect seeds focus + anchor
  // from the fresh position); same track → re-seed the continuous anchor +
  // recompute focus from the fresh position (drift correction); stopped → say
  // so — never substitute a recent track (RFC).
  const [notice, setNoticeText] = useState<string | null>(null)
  // Counts the messages set here, so the same words said twice show twice.
  const [noticeSeq, setNoticeSeq] = useState(0)
  const setNotice = useCallback((next: string | null | ((v: string | null) => string | null)) => {
    setNoticeText(next)
    if (typeof next === 'string')
      setNoticeSeq(v => v + 1)
  }, [])
  // FEAT-lyrics-viewer-playback Step 1 — a read requested while one is in
  // flight is REMEMBERED, not dropped. `refreshing` state alone made a second
  // caller a no-op, which was harmless while the only callers were a human tap
  // and a rare end-of-track fire. The transport bar changes that: ⏭⏭ in quick
  // succession issues two identity reads, and losing the second leaves the
  // viewer showing an earlier track's lyrics with nothing left to correct it.
  // A ref, not state, because the guard must be exact within one tick.
  const refreshingRef = useRef(false)
  const refreshQueued = useRef(false)
  // Unmounted viewers stop reading: the end burst and the trailing catch-up below
  // would otherwise keep adopting into the session for a screen nobody has open.
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  /**
   * The read behind `refresh()`. Spotify goes through the session
   * (OPS-project-stabilization Step 2A, finding B) so what this viewer sees is what
   * every other surface sees; only a mirror tab, which may not adopt, still reads on
   * its own — and `observed` then keeps the session's older answer from undoing it.
   */
  const readForRefresh = async (youtube: boolean): Promise<LivePlayback | 'superseded'> => {
    if (youtube)
      return readYouTubeLyricsPlayback()
    const o = await playbackSession.observeLive()
    if (o.k === 'adopted')
      return o.live
    if (o.k === 'superseded')
      return 'superseded'
    const r = await readLivePlayback()
    // A mirror may not adopt. When its own answer disagrees with what the owner
    // broadcasts, that is news for the owner — and only then is it worth the
    // owner's read (`syncFromLive` forwards a sync request from a mirror).
    if ((r.state === 'playing' || r.state === 'paused') && r.trackId !== playbackSession.currentSpotifyTrackId())
      void playbackSession.syncFromLive()
    return r
  }
  const refresh = async (source: ResyncSource = 'manual'): Promise<RefreshOutcome> => {
    if (refreshingRef.current) {
      refreshQueued.current = true
      return 'queued'
    }
    refreshingRef.current = true
    try {
      const provider = providerStore.getSnapshot()
      const r = await readForRefresh(provider.provider === 'youtube')
      const latest = providerStore.getSnapshot()
      // An old provider response must not replace the song selected meanwhile.
      if (r === 'superseded' || latest !== provider)
        return 'superseded'
      if (r.state === 'playing' || r.state === 'paused') {
        observed.current = { trackId: r.trackId, readAtMs: r.readAtMs }
        setPlayhead(r.progressMs, r.readAtMs, r.durationMs)
        // No ack→apply guards here any more. This component no longer issues
        // transport, so there is no in-flight command of its own for a read to
        // contradict; `playbackSession` owns that race and its own reads discard
        // themselves against `localWriteSeq`. What is left is an honest read used
        // for the manual ↻, a visibility return, the end-of-track re-sync and the
        // fallback path below — none of which can be racing a local write.
        setNotice(null)
        setContext(r.contextUri ? { uri: r.contextUri, type: r.contextType ?? '' } : null)
        // Re-render the blur backdrop against the current track's cover (Step 2).
        setCoverUrl(r.albumCoverUrl)
        setMeta({ track: r.track, artist: r.artist, artists: r.artists })
        setDurationMs(r.durationMs)
        setPlaying(r.state === 'playing')
        if (r.trackId !== trackId) {
          // Track changed → swap segments; the load effect seeds both focus
          // and the continuous anchor from the fresh position.
          pendingSeed.current = r.progressMs != null ? { ms: r.progressMs, wallMs: r.readAtMs } : null
          setTrackId(r.trackId)
        }
        else {
          // Same track → re-seed the CONTINUOUS anchor from the fresh position
          // (previously a one-shot focus only). A successful re-sync also exits
          // suspend so the freshly corrected position resumes following.
          // A paused read re-anchors too: the anchor then holds the REAL held
          // position, so the frozen line is exact rather than guessed, and a
          // later resume resumes from truth.
          logResidual(source, r.progressMs, r.readAtMs, r.state)
          applyAnchor(r.progressMs, r.readAtMs, r.state === 'playing')
        }
      }
      else if (r.state === 'idle') {
        setNotice(NOTHING_PLAYING)
        setPlaying(false)
        setContext(null)
      }
      else {
        setNotice('재생 상태를 확인하지 못했어요')
      }
      return r
    }
    finally {
      refreshingRef.current = false
      // Exactly one catch-up read, whatever piled up behind this one — the
      // queue is a boolean, so a burst collapses to a single trailing read
      // rather than replaying every dropped call (D28: still no polling).
      if (refreshQueued.current) {
        refreshQueued.current = false
        if (alive.current)
          void refresh(source)
      }
    }
  }

  // Latest-ref so the estimate loop can fire the end-of-track auto re-sync
  // without carrying refresh's per-render identity in its effect deps.
  const refreshRef = useRef(refresh)
  useEffect(() => {
    refreshRef.current = refresh
  })

  /**
   * The end-of-track burst (OPS-project-stabilization Step 2A, finding C). Settles
   * on the first read that names a different song, a same-song restart near zero
   * (repeat-one), or a newer session answer; keeps asking through a stale same-song
   * read, `unavailable` and a transitional `idle`. An `idle` that outlasts the whole
   * budget is a genuine stop — `refresh()` has already said so, and nothing re-arms
   * until a fresh position arrives.
   *
   * When the session itself is confirming this boundary it already spends the same
   * burst, and this viewer adopts its answer; a second burst would only double the
   * reads.
   */
  const confirmEnd = async () => {
    const ending = trackId
    if (playbackSession.boundaryConfirmationPending() && playbackSession.currentSpotifyTrackId() === ending) {
      deferredEnd.current = ending
      return
    }
    let last: RefreshOutcome | null = null
    await confirmTransport(
      async () => {
        // Hidden or closed: stop spending reads. A hidden tab re-checks on return.
        if (!alive.current || document.hidden) {
          last = 'superseded'
          if (alive.current)
            endSynced.current = false
          return
        }
        last = await refreshRef.current('end')
      },
      () => {
        const r: RefreshOutcome | null = last
        if (r === 'superseded')
          return true
        if (r == null || r === 'queued' || r.state === 'unavailable' || r.state === 'idle')
          return false
        if (r.trackId !== ending)
          return true
        return (r.progressMs ?? 0) < EPOCH_RESTART_MS
      },
      { tries: END_CONFIRM_TRIES, gapMs: END_CONFIRM_GAP_MS },
    )
  }
  const confirmEndRef = useRef(confirmEnd)
  useEffect(() => {
    confirmEndRef.current = confirmEnd
  })

  // An uncached YouTube identity has no Spotify id for the ordinary adoption
  // effect yet. Resolve only on identity changes, through the same refresh path.
  useEffect(() => {
    if (canRefresh && providerState.provider === 'youtube' && playbackSession.currentSpotifyTrackId() == null)
      void refreshRef.current('session')
  }, [canRefresh, providerState.provider, providerState.trackId, providerState.videoId, sessionState.currentItemId, sessionState.external?.spotifyTrackId])

  // ARCH-playback-authority-convergence Step 1 — transport is the SESSION's.
  //
  // What was here: a `transportDead` boolean, a `commandBusy` ref, direct
  // `sendPlayerCommand()` calls, and two confirmation loops (`confirmSkip`,
  // `confirmJump`). Between them they reproduced, badly, machinery
  // `playbackSession` already owned — and the reproduction had three defects the
  // original does not:
  //
  //   · it never consulted ownership, so in a mirror tab whose owner holds the
  //     in-page SDK device these buttons worked while the Global Player's
  //     identical buttons two inches away were correctly disabled;
  //   · `confirmJump` DISCARDED `confirmTransport`'s boolean, so a confirmation
  //     that ran out of budget left this viewer showing track B while Spotify
  //     played A, with nothing left anywhere to correct it;
  //   · `if (commandBusy.current) return` silently swallowed a second ⏭ while the
  //     button still looked pressable.
  //
  // Now: `canControl` decides whether the buttons are offered at all (identical
  // predicate to the Global Player's, imported from the session rather than
  // re-derived), and every press is a session action. Failures come back as the
  // session's own notice; identity converges because the session is the only
  // writer.
  const canControl = canControlPlayback(sessionState)
  // Only while this viewer is bound to live playback — the static/debug entry has
  // no relationship to the session and must not inherit its sentences.
  const sessionNotice = canRefresh ? sessionState.notice?.message ?? null : null
  // The session owns this now (ARCH-playback-authority-convergence Step 3). Step 1
  // kept a local boolean and DISABLED the buttons on it, which is honest but still
  // loses the second press of a ⏭⏭ — there is nothing left to press. Transport
  // coalesces at the session (latest-intent, depth 1), so the buttons stay live and
  // this only says a command is in the air. Reading `sessionState.transportBusy`
  // rather than counting locally also makes the indicator right when the press came
  // from another surface — the Global Player two inches away, or another tab.
  const transportBusy = sessionState.transportBusy

  const runTransport = async (action: () => Promise<unknown>) => {
    if (!canControl)
      return
    await action()
  }

  // FEAT-lyrics-viewer-playback Step 3 — tapping a queue row. The chain still
  // lives in `queueJump.ts`; what moved is WHO calls it. The session runs the
  // confirmation burst and, when the burst is exhausted, has already re-adopted
  // whatever is genuinely playing — so a failed jump ends as a sentence, never as
  // a viewer stranded on a track that is not sounding.
  const jumpTo = async (index: number) => {
    // A jump CANNOT coalesce (Step 3): it replaces Spotify's context with a whole
    // tail, so running a second one behind the first would issue two competing
    // lists. It therefore keeps the shipped rule for anything that cannot
    // coalesce — the rows RENDER disabled while one is in flight, and this guard
    // is the backstop for a press that outruns a render.
    //
    // `nonCoalescingBlocked` covers the OTHER direction, which review caught:
    // ⏭ and the queue rows are on the same screen (the transport bar renders on
    // the queue view too), a ⏭ goes through `playFrom` → `play({uris: tail})`,
    // and until this guard went in a row tap during that flight issued a second
    // competing `play`. Whichever landed last owned the audio, while the session
    // had already recorded the ⏭ target as current.
    if (jumpingIndex != null || !canControl || nonCoalescingBlocked(sessionState))
      return
    if (queue.k !== 'ready' || !queue.data.ok)
      return
    setJumpingIndex(index)
    try {
      const r = await playbackSession.jumpToSpotifyQueue(queue.data.items, index, context)
      if (r.ok) {
        setNotice(null)
        // Identity is NOT written here. The session confirmed the track and this
        // viewer adopts it through the session-adoption effect below, which is the
        // whole point: one writer, one truth.
        return
      }
      if (r.reason === 'nothing-to-send' || r.reason === 'forwarded')
        return
      setNotice(
        r.reason === 'no-capability' ?
          '이 계정이나 기기에서는 조작할 수 없어요' :
          r.reason === 'token' ?
            'Spotify 연결이 끊겼어요. 다시 연결해 주세요' :
            '그 곡으로 넘어가지 못했어요. 잠시 후 다시 시도해 주세요',
      )
    }
    finally {
      setJumpingIndex(null)
    }
  }

  // FEAT-lyrics-sync-precision Step 2 — event-driven re-anchoring, reduced by
  // ARCH-playback-authority-convergence Step 1 to a FALLBACK.
  //
  // `playbackSession` now reconciles every `MYBLOG_PLAYBACK_CHANGED` itself, with
  // leading+trailing coalescing, and this viewer adopts the result through the
  // effect below. So the normal path costs this component zero reads. What remains
  // is the case the session genuinely cannot serve: it has no confirmed Spotify
  // track id for what is sounding (a cold URI cache, or nothing adopted yet), so
  // there is nothing for the viewer to adopt and its own read is the only source.
  //
  // The old floor here was a LEADING-edge throttle with no trailing call, which is
  // the A→B→C bug: three skips inside 1.5s left the viewer parked on B forever.
  // Rebuilt as leading + trailing — the first event reads immediately, anything
  // during the floor sets `dirty`, and the floor's end spends exactly one more
  // read. The last state can no longer be the one that is dropped.
  useEffect(() => {
    if (!canRefresh)
      return
    let lastAtMs = 0
    let dirty = false
    let floorTimer: number | null = null
    const fire = (source: ResyncSource) => {
      lastAtMs = performance.now()
      void refreshRef.current(source)
    }
    const resync = (source: ResyncSource) => {
      // Session-confirmed identity beats a viewer-local read; if the session can
      // name the track, the adoption effect below is already handling this event.
      if (playbackSession.currentSpotifyTrackId() !== null)
        return
      const now = performance.now()
      const waited = now - lastAtMs
      if (waited >= EVENT_RESYNC_FLOOR_MS) {
        fire(source)
        return
      }
      dirty = true
      if (floorTimer == null) {
        floorTimer = window.setTimeout(() => {
          floorTimer = null
          if (!dirty)
            return
          dirty = false
          fire(source)
        }, EVENT_RESYNC_FLOOR_MS - waited)
      }
    }
    const onCommand = () => resync('command')
    // Leaving the tab to operate Spotify elsewhere is precisely the case where
    // "playback kept running" stops being true.
    const onVisible = () => {
      if (!document.hidden)
        resync('visibility')
    }
    window.addEventListener(MYBLOG_PLAYBACK_CHANGED, onCommand)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener(MYBLOG_PLAYBACK_CHANGED, onCommand)
      document.removeEventListener('visibilitychange', onVisible)
      if (floorTimer != null)
        window.clearTimeout(floorTimer)
    }
  }, [canRefresh])

  /**
   * Adopt `playbackSession`'s view of what is playing.
   *
   * ARCH-entity-interaction-domain-audit Step 3c shipped this for the ANCHOR only,
   * and gated it on `currentSpotifyTrackId() === trackId` — so a session that had
   * authoritatively moved on to track C could not move a viewer sitting on B. It
   * could only ever confirm what the viewer already believed.
   *
   * ARCH-playback-authority-convergence Step 1 makes it adopt IDENTITY too, which
   * is the rule the whole RFC turns on: **session-confirmed identity beats a
   * viewer-local guess.** A confirmed different track swaps the lyric document; a
   * confirmed same track re-anchors as before. The one thing that is still deferred
   * to the viewer's own read is the case the session cannot answer —
   * `currentSpotifyTrackId()` is null because no URI has resolved — where adopting
   * would mean adopting nothing.
   *
   * The `awaiting*` guards this effect used to carry are gone with the state
   * machine they belonged to: this viewer issues no commands of its own any more,
   * so there is no local optimism for a session update to overwrite.
   */
  useEffect(() => {
    const sessionTrackId = playbackSession.currentSpotifyTrackId()
    if (sessionTrackId == null) {
      // Nothing current at all, after a boundary this viewer deferred: the
      // session's burst settled on a stop. Say so, as this viewer's own burst would.
      if (deferredEnd.current === trackId && !sessionState.playing && sessionState.currentItemId == null && sessionState.external == null) {
        setPlaying(false)
        setNotice(NOTHING_PLAYING)
      }
      return
    }
    deferredEnd.current = null
    if (sessionState.playing)
      setNotice(v => (v === NOTHING_PLAYING ? null : v))
    if (sessionTrackId !== trackId) {
      // OPS-project-stabilization Step 2A (finding B): "session-confirmed beats a
      // viewer-local guess" holds only while the session's answer is the NEWER one.
      // This viewer's own read of `trackId` is not a guess — it is an observation
      // with a timestamp — and a session snapshot whose anchor was taken before it
      // (a mirror's broadcast of the owner's stale A, an adoption that started
      // earlier) is the older claim. A local command stamps `performance.now()` and
      // an adoption its own `readAtMs`, so those win as before. A session identity
      // with NO anchor has no age to compare, and is adopted as it always was.
      // Cross-tab anchors are rebuilt from `Date.now()`, so a wall-clock jump can
      // misorder a mirror's comparison by the size of the jump; the next owner
      // read corrects it.
      const seen = observed.current
      if (seen?.trackId === trackId && sessionState.anchor != null && sessionState.anchor.wallMs < seen.readAtMs)
        return
      // Identity moved under us — a skip from the Global Player, a natural track
      // change, another tab. Seed the new document from the session's own anchor
      // so the swap lands on the right line instead of at 0.
      const a = sessionState.anchor
      pendingSeed.current = a ? { ms: a.ms, wallMs: a.wallMs } : null
      const row = playbackSession.currentRow()
      setCoverUrl(sessionState.external?.albumCoverUrl ?? row?.cover ?? null)
      setMeta({
        track: sessionState.external?.title ?? row?.title ?? null,
        artist: sessionState.external?.artist ?? row?.artist ?? null,
        // Artist ids are not in either source; the next live read fills them, and
        // plain text until then is honest rather than wrong.
        artists: [],
      })
      setDurationMs(sessionState.durationMs)
      setPlaying(sessionState.playing)
      setPlayhead(a?.ms ?? null, a?.wallMs, sessionState.durationMs)
      setNotice(null)
      setTrackId(sessionTrackId)
      return
    }
    if (sessionState.anchor == null)
      return
    logResidual('session', sessionState.anchor.ms, sessionState.anchor.wallMs, sessionState.playing ? 'playing' : 'paused')
    setDurationMs(sessionState.durationMs)
    setPlaying(sessionState.playing)
    setPlayhead(sessionState.anchor.ms, sessionState.anchor.wallMs, sessionState.durationMs)
    applyAnchor(sessionState.anchor.ms, sessionState.anchor.wallMs, sessionState.playing)
  }, [sessionState.anchor, sessionState.playing, sessionState.durationMs, sessionState.currentItemId, sessionState.external, trackId])

  /**
   * An explicit line tap is a SEEK (ARCH-playback-authority-convergence Step 1).
   *
   * It used to move this component's clock anchor and nothing else, which made the
   * viewer confidently wrong: real playback at 1:10, a tap on the 2:35 line, and
   * from then on the lyrics ran from 2:35 over audio still at 1:10 with no way back
   * except a manual ↻. Tapping a line means "play from here" — nobody taps a lyric
   * to re-time a caption.
   *
   * The distinction the RFC draws, and this file now honours: swipe / wheel / ↑↓
   * are BROWSE — visual only, playback untouched, `step()` below. A line tap is
   * INTENT — it goes to the provider through `playbackSession.seekTo`.
   *
   * The optimistic re-anchor is `seekTo`'s own `onReanchored` callback, so the
   * viewer moves the instant the command is accepted and, if it is not, never moves
   * at all — the session reconciles from a live read and this viewer adopts that,
   * rather than running an independent clock from a position nothing is playing.
   */
  const seekToLine = (next: number) => {
    const start = segs[next]?.start_ms
    // Untimed lines carry no position to seek to — the visual focus moves
    // best-effort and the next scheduled boundary reclaims it, exactly as before.
    if (start == null) {
      clearSuspendTimer()
      setSuspended(false)
      setFocus(next)
      return
    }
    // Static/debug entries have no live playback binding, so their historical
    // local-navigation behavior remains appropriate.
    if (!canRefresh) {
      setAnchor({ ms: start, wallMs: performance.now() })
      clearSuspendTimer()
      setSuspended(false)
      setFocus(next)
      return
    }
    // A mirror may browse the lyric document but must not rewrite the local
    // playback anchor: the unchanged live position is what browse return uses
    // to restore following after its idle timeout.
    if (!canControl) {
      armSuspend()
      setFocus(next)
      return
    }
    clearSuspendTimer()
    setSuspended(false)
    void playbackSession.seekTo(start, () => {
      // Accepted — re-anchor here and follow from this line.
      setAnchor({ ms: start, wallMs: performance.now() })
      setFocus(next)
    }).then((r) => {
      if (r && !r.ok)
        setNotice('그 위치로 이동하지 못했어요')
    })
  }

  const step = (delta: number) => {
    setFocus(f => Math.max(0, Math.min(n - 1, f + delta)))
  }

  // Keep the focused segment at ~42% viewport height by translating the whole
  // list (compositor-only) instead of scrolling the container. `.lyv-scroll`
  // is overflow:hidden, so `scrollTo({behavior:'smooth'})` was a NON-composited
  // scroll — WebKit repainted the large-type list every animation frame (the
  // reported iPhone/Mac stutter). A `transform` transition never repaints, its
  // duration/easing are ours (CSS `.lyv-list`), and a new focus mid-animation
  // retargets smoothly instead of restarting a native scroll. The focus
  // emphasis stays layout-neutral, so offsets are final at render time.
  // Cached line-center offsets: reading offsetTop/clientHeight forces a full
  // layout of the large-type list, so measure once per (track, 번역 toggle,
  // resize) instead of on every focus step — a per-step forced layout was part
  // of the WebKit step hitch. Offsets are transform-independent, so moving the
  // list never invalidates them.
  const measureRef = useRef<{ centers: number[], boxH: number } | null>(null)

  const applyCenter = (i: number, instant: boolean) => {
    const box = scrollRef.current
    const list = listRef.current
    if (!box || !list)
      return
    let m = measureRef.current
    if (!m) {
      m = {
        centers: segRefs.current.slice(0, n).map(el => (el ? el.offsetTop + el.offsetHeight / 2 : 0)),
        boxH: box.clientHeight,
      }
      measureRef.current = m
    }
    const center = m.centers[i]
    if (center == null)
      return
    const y = m.boxH * 0.42 - center
    if (instant) {
      list.style.transition = 'none'
      list.style.transform = `translate3d(0, ${y}px, 0)`
      void list.offsetHeight // flush so restoring the transition can't animate this jump
      list.style.transition = ''
    }
    else {
      list.style.transform = `translate3d(0, ${y}px, 0)`
    }
  }

  // A translation arriving (or a new track's) changes every line's height, so
  // measure again and land at once: the sung line stays where it was.
  useEffect(() => {
    measureRef.current = null
    positionedRef.current = false
  }, [showKo, lyricsData])

  // Another typeface, or its file landing, moves every line. Land on the line at
  // once: a glide from the old layout would read as the song jumping.
  useEffect(() => {
    measureRef.current = null
    positionedRef.current = false
  }, [face, fontLoaded])

  useEffect(() => {
    if (n === 0) {
      positionedRef.current = false
      measureRef.current = null
      return
    }
    // Queue screen open (Step 2): the list is unmounted, so `applyCenter` would
    // early-return on its null refs anyway — but it would ALSO leave
    // `positionedRef` true, and the return would then glide the remounted list
    // up from its identity transform instead of landing. The clock keeps
    // running underneath, so `focus` may well have moved on by then; forcing
    // the next centre to be instant is what makes "return lands on the right
    // line" true rather than merely eventual. The offset cache stays valid —
    // same content, and the head/transport around it never changed size.
    if (view === 'queue') {
      positionedRef.current = false
      return
    }
    // First position after (re)load lands instantly; reduced-motion users get
    // no animation either way (CSS transition: none under the media query).
    applyCenter(focus, !positionedRef.current)
    positionedRef.current = true
  }, [focus, n, showKo, view, face, fontLoaded, lyricsData])

  // Re-center instantly on viewport changes (rotation, keyboard, resize) —
  // sizes changed, so drop the offset cache before re-measuring.
  useEffect(() => {
    if (n === 0)
      return
    const onResize = () => {
      measureRef.current = null
      applyCenter(focus, true)
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [focus, n])

  // Clock-estimate follow (FEAT-lyrics-viewer-controls Step 1, rebuilt by
  // FEAT-lyrics-sync-precision Step 1). Suspend tears the scheduler down
  // entirely; the anchor keeps aging in wall-clock so return snaps directly to
  // the current line rather than catching up steps.
  //
  // The 250ms interval is gone. One timer is armed for the EXACT instant the
  // next timed segment starts, so the crossing error drops from 0-250ms (mean
  // +125, always late) to roughly one frame. Every fire recomputes the focus
  // from the anchor rather than stepping a counter, so a timer that fires late
  // — background-tab throttling clamps timeouts to ~1s — lands on the right
  // line anyway. That makes lateness the only possible failure, never drift,
  // and it never accumulates across a long instrumental gap.
  useEffect(() => {
    // `!playing` (Step 2) freezes rather than tears down: the scheduler simply
    // never arms, so the focus holds at the last computed line. The anchor is
    // NOT aged past a pause either — a paused read re-anchors it to the real
    // held position — so resuming picks up from truth, not from a clock that
    // kept running while the music did not.
    if (!trackable || suspended || !playing || n === 0)
      return
    let timer: number | null = null
    const clear = () => {
      if (timer != null) {
        window.clearTimeout(timer)
        timer = null
      }
    }
    const arm = () => {
      clear()
      // No position seed yet (e.g. a static/debug entry has no playback
      // binding) — nothing to estimate from. Seeding one bumps `anchorSeq`,
      // which re-runs this effect.
      const a = anchor.current
      if (!a)
        return
      const estimatedMs = estimateMs(a) + leadMs
      // End-of-track detection used to share this timer. It has its own effect
      // below now (OPS-project-stabilization Step 2A, finding C): every condition
      // that stands this scheduler down — no timestamps, a browse, no lines — is a
      // condition under which the song still ends.
      setFocus((f) => {
        const nf = focusIndexForMs(segs, estimatedMs)
        return nf !== f ? nf : f
      })
      // Playback runs at 1.0x, so the gap to the next line in track time is also
      // the wall-clock delay.
      const boundary = nextBoundaryMs(segs, estimatedMs)
      if (boundary == null)
        return // past the last line — nothing left to do
      timer = window.setTimeout(arm, Math.max(0, boundary - estimatedMs))
    }
    arm()
    // A throttled or skipped timer leaves the focus stale while hidden; re-arm
    // on return so it corrects immediately instead of at the next boundary.
    const onVisible = () => {
      if (!document.hidden)
        arm()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      clear()
    }
  }, [trackable, suspended, playing, n, segs, anchorSeq, leadMs])

  /**
   * End-of-track detection (FEAT-lyrics-end-resync), on its own clock since
   * OPS-project-stabilization Step 2A (finding C).
   *
   * Runs off `playhead`, which every live position feeds, so plain / missing /
   * loading / failed lyrics, a browse and the queue view no longer switch it off.
   * One timer to `duration + END_GRACE_MS`; when it passes, one bounded burst.
   * Held back while hidden so a backgrounded tab never fires the request; the
   * visibility listener re-checks and it goes out on return.
   */
  useEffect(() => {
    if (!canRefresh || !playing || durationMs == null)
      return
    let timer: number | null = null
    const clear = () => {
      if (timer != null) {
        window.clearTimeout(timer)
        timer = null
      }
    }
    const check = () => {
      clear()
      const p = playhead.current
      if (!p || endSynced.current)
        return
      const endAtMs = durationMs + END_GRACE_MS
      const estimatedMs = estimateMs(p)
      if (estimatedMs < endAtMs) {
        timer = window.setTimeout(check, endAtMs - estimatedMs)
        return
      }
      if (document.hidden)
        return
      endSynced.current = true
      void confirmEndRef.current()
    }
    check()
    const onVisible = () => {
      if (!document.hidden)
        check()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      clear()
    }
  }, [canRefresh, playing, durationMs, playheadSeq])

  /**
   * OPS-project-stabilization Step 2A (OQ2, owner decision 2026-10-01) — while this
   * viewer is bound to live playback, the session watches for a skip, seek or pause
   * made in another Spotify client. No event reports those to a visible tab, and
   * without this the viewer kept song A's lyrics up until A's estimated end. The
   * watch is the session's (one reader, quiet unless something changed); this
   * viewer only asks for it and adopts the result like any other session answer.
   */
  useEffect(() => {
    if (canRefresh)
      return playbackSession.watchExternalPlayback()
  }, [canRefresh])

  // On a phone, previous / next / queue show on a touch and leave again. Play
  // and close never move. They stay while there is nothing to read.
  const [awake, setAwake] = useState(true)
  const awakeTimer = useRef<number | null>(null)
  const wake = useCallback(() => {
    setAwake(true)
    if (awakeTimer.current != null)
      window.clearTimeout(awakeTimer.current)
    awakeTimer.current = window.setTimeout(() => setAwake(false), CONTROLS_HIDE_MS)
  }, [])
  useEffect(() => {
    wake()
    return () => {
      if (awakeTimer.current != null)
        window.clearTimeout(awakeTimer.current)
    }
  }, [wake])
  const controlsShown = awake || !playing || view === 'queue' || !hasLines
  // A tap made while they were hidden only brings them back: lines fill the
  // screen, so revealing would otherwise seek.
  const revealingTap = useRef(false)
  const onPanelPointerDown = () => {
    revealingTap.current = !controlsShown && !window.matchMedia?.(WIDE_QUERY).matches
    wake()
  }
  // The buttons come back under the finger before it lifts, so the click would
  // land on one of them.
  const onPanelClick = (e: MouseEvent<HTMLDivElement>) => {
    if (revealingTap.current && (e.target as Element).closest('.lyv-extra')) {
      revealingTap.current = false
      e.preventDefault()
      e.stopPropagation()
    }
  }

  // Vertical swipe/drag = manual navigation (touch-action: none on the scroll
  // area hands touch pans to us). Dragging up (finger/pointer moves up) reads
  // forward, matching natural scroll direction. A real drag suppresses the
  // click that fires on pointerup so it can't double as tap-to-focus.
  const drag = useRef<{ y0: number, applied: number, moved: boolean } | null>(null)
  const suppressTap = useRef(false)
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0)
      return
    drag.current = { y0: e.clientY, applied: 0, moved: false }
    suppressTap.current = false
  }
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d)
      return
    const dy = e.clientY - d.y0
    if (Math.abs(dy) > 8 && !d.moved) {
      d.moved = true
      suppressTap.current = true
      // Capture only once a real drag begins. Capturing on pointerdown
      // retargets pointerup/click to this container, so a plain tap's click
      // never reaches the segment button (tap-to-focus goes dead).
      try {
        e.currentTarget.setPointerCapture(e.pointerId)
      }
      catch { /* pointer already released — drag still tracks via bubbling */ }
    }
    // Idle = no input at all, so EVERY moved event extends the window (like
    // wheel) — extending only on applied line steps would let the return fire
    // under a finger resting mid-drag.
    if (d.moved) {
      armSuspend()
      wake()
    }
    const want = Math.trunc(-dy / DRAG_STEP)
    if (want !== d.applied) {
      step(want - d.applied)
      d.applied = want
    }
  }
  const onPointerEnd = () => {
    drag.current = null
  }

  // Wheel = control-equivalent stepping on desktop (the list itself is not a
  // free-scroll surface; focus motion is the only scroll).
  const wheelAcc = useRef(0)
  const onWheel = (e: WheelEvent<HTMLDivElement>) => {
    // Wheel streams are synthetic browse input already; every event extends
    // suspend even when accumulated delta has not crossed a line yet.
    armSuspend()
    wake()
    wheelAcc.current += e.deltaY
    if (Math.abs(wheelAcc.current) >= WHEEL_STEP) {
      step(Math.sign(wheelAcc.current))
      wheelAcc.current = 0
    }
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    revealingTap.current = false
    wake()
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      armSuspend()
      step(1)
    }
    else if (e.key === 'ArrowUp') {
      e.preventDefault()
      armSuspend()
      step(-1)
    }
  }

  // Stable handlers for the memoized lines (latest-ref pattern, same as
  // refreshRef): identity never changes, so a focus step's shallow compare
  // re-renders only the lines whose `cls` flipped.
  const seekToLineRef = useRef(seekToLine)
  useEffect(() => {
    seekToLineRef.current = seekToLine
  })
  const onLineTap = useCallback((i: number) => {
    if (suppressTap.current)
      return
    if (revealingTap.current) {
      revealingTap.current = false
      return
    }
    seekToLineRef.current(i)
  }, [])
  const registerLine = useCallback((i: number, el: HTMLButtonElement | null) => {
    segRefs.current[i] = el
  }, [])

  // 재생 중인 곡이 없어요 stays until playback returns; the rest pass. Each source
  // is timed on its own, so a faded message never hides a later one.
  const localNote = useBriefly(notice, notice === NOTHING_PLAYING ? null : NOTE_MS, trackId, noticeSeq)
  const sessionNote = useBriefly(sessionNotice, NOTE_MS, trackId, canRefresh ? sessionState.notice : null)
  const manualNote = useBriefly(hasLines && !trackable ? '직접 넘겨 보세요' : null, NOTE_MS, trackId)
  const status = localNote ?? sessionNote ?? manualNote ?? translationNote

  // A sentence split over lines is lifted and spaced as one.
  const spans = sentenceSpans(segs)
  const grouped = spans.some(([from, to]) => to > from)
  const sung = spans[focus]

  const coverStyle = coverUrl ? { backgroundImage: `url("${coverUrl}")` } : undefined
  const artists = (meta.artist || meta.artists.length > 0) ? <ArtistNames artists={meta.artists} text={meta.artist} /> : null
  const transportOff = !canControl || sessionState.noActiveDevice || sessionState.pendingItemId != null || sessionState.pendingLabel != null

  return (
    <div className="scrim lyv-scrim" role="dialog" aria-modal="true" aria-label="가사 뷰어">
      <div
	ref={panelRef}
	className="lyv-panel"
	data-lyv-style={lyvStyle}
	data-lyv-view={view}
	data-lyv-state={hasLines ? 'lines' : phase.k === 'ready' ? 'empty' : phase.k}
	data-lyv-controls={controlsShown ? 'shown' : 'hidden'}
	data-lyv-browse={suspended ? '' : undefined}
	data-lyv-manual={hasLines && !trackable ? '' : undefined}
	onKeyDown={onKeyDown}
	onPointerDownCapture={onPanelPointerDown}
	onClickCapture={onPanelClick}
      >
        {/* The blurred cover, drawn only by the 흐리게 style. A CSS background
            (no pixel reads), re-rendered on a track swap. */}
        <div className={coverUrl ? 'lyv-bg' : 'lyv-bg is-empty'} aria-hidden="true" style={coverStyle} />
        <div className="lyv-bg-overlay" aria-hidden="true" />

        {view === 'queue' && (
          <>
            <button type="button" className="lyv-icon lyv-head-back" onClick={backToLyrics} aria-label="가사로 돌아가기">{ICON_BACK}</button>
            <span className="lyv-queue-head">대기열</span>
          </>
        )}
        <button type="button" className="lyv-icon lyv-close" onClick={onClose} aria-label="닫기">{ICON_CLOSE}</button>

        <div className="lyv-side">
          <div className="lyv-id" data-says={status ? '' : undefined}>
            <span className="lyv-art" style={coverStyle} aria-hidden="true" />
            <div className="lyv-id-text">
              {meta.track && <div className="lyv-title">{meta.track}</div>}
              {/* The artist's line is also the only place the screen speaks. */}
              <div className="lyv-artist" aria-live="polite">
                {status ? <span role="status">{status}</span> : artists}
              </div>
            </div>
          </div>

          {/*
            FEAT-lyrics-viewer-playback Step 1 — transport, live entries only.
            Outside the lyrics themselves on purpose: loading, a load error and
            "가사 없음" are exactly the states the owner needs ⏭ in.
          */}
          {canRefresh && (
            <div className="lyv-transport">
              {/* A mirror tab whose owner holds the in-page device offers to take
                  over; the banner renders itself away otherwise. */}
              <PlaybackOwnerBanner state={sessionState} className="lyv-owner-banner" />
              <div className="lyv-transport-main">
                <button
	type="button"
	className="lyv-icon lyv-tbtn lyv-extra"
	disabled={transportOff}
	aria-busy={transportBusy || undefined}
	onClick={() => {
                    void runTransport(() => playbackSession.previous())
                  }}
	aria-label="이전 곡"
                >
                  {ICON_PREV}
                </button>
                <button
	type="button"
	className="lyv-icon lyv-tbtn is-play"
	disabled={transportOff}
	aria-busy={transportBusy || undefined}
	onClick={() => {
                    void runTransport(() => playbackSession.togglePlay())
                  }}
	aria-label={playing ? '일시정지' : '재생'}
                >
                  {playing ? ICON_PAUSE : ICON_PLAY}
                </button>
                <button
	type="button"
	className="lyv-icon lyv-tbtn lyv-extra"
	disabled={transportOff}
	aria-busy={transportBusy || undefined}
	onClick={() => {
                    void runTransport(() => playbackSession.next())
                  }}
	aria-label="다음 곡"
                >
                  {ICON_NEXT}
                </button>
              </div>
              {/* A toggle: a queue read and a transport command fail apart, so it
                  is not gated on the buttons beside it. */}
              <button
	type="button"
	className="lyv-icon lyv-tbtn lyv-extra lyv-transport-queue"
	aria-pressed={view === 'queue'}
	onClick={() => setView(v => (v === 'queue' ? 'lyrics' : 'queue'))}
	aria-label="대기열"
              >
                {ICON_QUEUE}
              </button>
            </div>
          )}
        </div>

        <div className="lyv-main">
          {view === 'lyrics' && phase.k === 'loading' && <div className="lyv-status">불러오는 중…</div>}

          {view === 'lyrics' && phase.k === 'error' && (
            <div className="lyv-status">
              <p>가사를 불러오지 못했어요</p>
              <button type="button" className="lyv-text-btn" onClick={doc.reload}>다시 시도</button>
            </div>
          )}

          {view === 'lyrics' && phase.k === 'ready' && n === 0 && (
            <div className="lyv-status lyv-empty">
              <span className="lyv-art" style={coverStyle} aria-hidden="true" />
              {meta.track && (
                <div className="lyv-empty-id">
                  <div className="lyv-empty-title">{meta.track}</div>
                  <div className="lyv-empty-artist">{artists}</div>
                </div>
              )}
              <p>{emptyText}</p>
            </div>
          )}

          {view === 'queue' && (
            <QueueScreen
	rootRef={queueRef}
	cover={coverUrl}
	state={queue}
	onRetry={() => setQueueSeq(s => s + 1)}
	onJump={jumpTo}
	jumpDisabled={!canControl || jumpingIndex != null || nonCoalescingBlocked(sessionState)}
	jumpingIndex={jumpingIndex}
            />
          )}

          {view === 'lyrics' && hasLines && (
            <>
              <div className="lyv-body" style={{ '--lyric-face': face || undefined } as CSSProperties}>
                <div
	ref={scrollRef}
	className="lyv-scroll"
	onPointerDown={onPointerDown}
	onPointerMove={onPointerMove}
	onPointerUp={onPointerEnd}
	onPointerCancel={onPointerEnd}
	onWheel={onWheel}
                >
                  <div className="lyv-list" ref={listRef} data-grouped={grouped || undefined}>
                    {segs.map((s, i) => {
                      const d = Math.abs(i - focus)
                      // The other lines of the sung sentence are lifted; while
                      // there are any, the next line is not singled out.
                      const mate = i !== focus && sung != null && i >= sung[0] && i <= sung[1]
                      const alone = sung == null || sung[1] === sung[0]
                      const tier = i === focus ? 'is-focus' : mate ? 'is-mate' : d === 1 && alone ? 'is-near' : 'is-far'
                      const rel = i < focus ? ' is-past' : i > focus ? ' is-ahead' : ''
                      const join = i < spans[i][1] ? ' join-next' : ''
                      return (
                        <LyricsLine
	key={s.i}
	i={i}
	text={s.text}
	textKo={showKo && s.text_ko && s.text_ko !== s.text ? s.text_ko : null}
	cls={`lyv-line ${tier}${rel}${join}`}
	register={registerLine}
	onTap={onLineTap}
                        />
                      )
                    })}
                    {/* Only below the last line. */}
                    {report === 'idle' || report === 'sending' || report === 'error' ?
                      (
                        <button type="button" className="lyv-text-btn lyv-report" onClick={sendReport} disabled={report === 'sending'}>
                          {report === 'error' ? '다시 신고' : '가사가 틀려요'}
                        </button>
                      ) :
                      null}
                    {report !== 'idle' && report !== 'sending' && <p className="lyv-report-note" role="status">{REPORT_TEXT[report]}</p>}
                  </div>
                </div>
              </div>
              {suspended && (
                <button type="button" className="lyv-return" onClick={returnToFollow}>
                  {ICON_UP}
                  지금 줄로
                </button>
              )}
              {/* Position stays available to assistive tech without visual chrome. */}
              <span className="lyv-sr-only" aria-live="polite">
                {`${focus + 1} / ${n}${suspended ? ' · 따라가기 일시정지' : ''}`}
              </span>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

/**
 * The queue screen body (FEAT-lyrics-viewer-playback Step 2) — view only.
 *
 * Rows are tappable by default: the context → visible-tail fallback chain
 * removed the need to predict which entries Spotify can reach. A row stays
 * inert only when it carries no uri, because there is then nothing to send.
 *
 * Every failure resolves to a sentence INSIDE the panel. Nothing here closes
 * the viewer or disturbs the lyrics clock running behind it, so a queue that
 * cannot be read costs the member the queue and nothing else.
 */
function QueueScreen({ rootRef, cover, state, onRetry, onJump, jumpDisabled, jumpingIndex }: {
	rootRef: { current: HTMLDivElement | null }
	cover: string | null
	state: { k: 'loading' } | { k: 'ready', data: QueueResult }
	onRetry: () => void
	onJump: (index: number) => void
	jumpDisabled: boolean
	jumpingIndex: number | null
}) {
	if (state.k === 'loading') {
		return (
			<div ref={rootRef} className="lyv-queue">
				<div className="lyv-status">불러오는 중…</div>
			</div>
		)
	}
	const r = state.data
	if (!r.ok) {
		// 다시 시도 appears ONLY for the failure a retry can actually clear. A
		// missing scope and a dead connection both survive any number of
		// retries, so offering the button there would just be a lie with a
		// hover state.
		const message = r.reason === 'no-capability' ?
			'이 계정에서는 대기열을 볼 수 없어요' :
			r.reason === 'no-active-device' ?
				'재생 중인 기기가 없어요. Spotify 앱에서 재생을 시작해 주세요' :
				r.reason === 'token' ?
					'Spotify 연결이 끊겼어요. 다시 연결해 주세요' :
					'대기열을 불러오지 못했어요'
		// 다시 시도 appears for the two failures a retry CAN clear. Step 3 split
		// `no-active-device` out of `no-capability`, and it belongs on this side of
		// the line: the member opens Spotify and the very same read works. Folded
		// together, it told them their account could not see a queue and then hid
		// the one button that would have proved otherwise.
		const retryable = r.reason === 'transient' || r.reason === 'no-active-device'
		return (
			<div ref={rootRef} className="lyv-queue">
				<div className="lyv-status">
					<p>{message}</p>
					{retryable && (
						<button type="button" className="lyv-text-btn" onClick={onRetry}>다시 시도</button>
					)}
				</div>
			</div>
		)
	}
	if (!r.current && r.items.length === 0) {
		return (
			<div ref={rootRef} className="lyv-queue">
				<div className="lyv-status">대기열이 비어 있어요</div>
			</div>
		)
	}
	return (
		<div ref={rootRef} className="lyv-queue">
			<ul className="lyv-queue-list">
				{r.current && (
					<li className="lyv-queue-item is-current">
						<div className="lyv-queue-row is-now">
              <span className="lyv-art" style={cover ? { backgroundImage: `url("${cover}")` } : undefined} aria-hidden="true" />
              <QueueRowBody badge="재생 중" entry={r.current} />
      </div>
					</li>
				)}
				{r.items.map((it, i) => (
					// Spotify may legitimately repeat a track in one queue (a
					// looped album, a manually re-queued song), so the id alone
					// is not a key.
					// E4 (Step 3): an episode is NOT tappable. It stays in the list —
					// it really is in the member's queue and dropping it would make
					// this screen disagree with the Spotify app — but jumping to one
					// would hand the session a track `readLivePlayback` reports as
					// `idle`, so the viewer would go blank over audible playback. The
					// row rendered as a button until now purely because Spotify gives
					// episodes a uri.
					<li key={`${it.id}:${i}`} className="lyv-queue-item">
						{it.uri && it.mediaType !== 'episode' ?
							(
								<button
									type="button"
									className="lyv-queue-row is-tappable"
									disabled={jumpDisabled}
									aria-busy={jumpingIndex === i}
									onClick={() => onJump(i)}
								>
									<QueueRowBody entry={it} />
								</button>
							) :
							(
								<div className="lyv-queue-row">
									<QueueRowBody entry={it} />
								</div>
							)}
					</li>
				))}
			</ul>
		</div>
	)
}

/**
 * Title and artist — the same in all three row shapes (재생 중, a tappable row, a
 * uri-less inert row), so a later change cannot land in two of the three.
 */
function QueueRowBody({ badge, entry }: { badge?: string, entry: QueueEntry }) {
  return (
    <span className="lyv-queue-text">
      {badge && <span className="lyv-queue-badge">{badge}</span>}
      <span className="lyv-queue-title">{entry.name}</span>
      {entry.artist && <span className="lyv-queue-artist">{entry.artist}</span>}
    </span>
  )
}
