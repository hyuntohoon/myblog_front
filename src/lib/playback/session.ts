// FEAT-playback-bucket-player Step 6 — the playback SESSION.
//
// One observable singleton in the `bucketStore` idiom, subscribed by both player
// forms. The rule that shapes this whole file: **the session holds only what the
// bucket tree does not**. Current item, play state, position anchor, rung/degraded,
// device, capability tier. NOT the queue — that is `lib/playback/queue.ts`'s
// projection over `bucketStore`, and duplicating it here would recreate exactly the
// drift `bucketStore` was built to end (three independent tree copies, Step 5's
// header comment spells it out).
//
// Every play/transport call goes through the shipped ladder (`@lib/spotifyPlayback`).
// This module never touches the provider player endpoint — defining it outside
// `lib/spotifyPlayback.ts` is a Step 6 review gate, because "a second play path by
// accident" is the RFC's first named risk.
//
// It also never calls `queueTrack()`. Starting at position n re-issues our own tail
// (`play({kind:'uris', …})`), so Spotify's queue is never written and there is no
// divergence to reconcile — T2, and the non-goal says it out loud so a later session
// does not "simplify" it back.
import type { BoardAlbum } from '@lib/buckets'
import type { LivePlayback } from '@components/member/lyrics/playback.api'
import type { QueueEntry } from '@components/member/lyrics/queue.api'
import type { JumpContext, JumpOutcome } from '@components/member/lyrics/queueJump'
import type { SetTrackLikedOutcome } from './provider'
import type { TailRow } from './uris'
import type { ClockAnchor } from '@lib/clockEstimate'
import type { PlaybackDevice, PlaybackModeOutcome, PlayerCommandOutcome, PlayFailure, PlayIntent, PlayOptions, PlayOutcome, PlayRung, RepeatMode, TransferOutcome } from '@lib/spotifyPlayback'
import type { OwnershipMessage } from './ownership'
import { captureAuthEpoch, isAuthEpochCurrent, subscribeAuthIdentity } from '@lib/authIdentity'
import { deleteBucketItem, replacePlaybackQueue } from '@lib/buckets'
import { bucketStore } from '@lib/pocketBuckit/bucketStore'
import { getInPageDeviceId, getStreamingToken, IN_PAGE_MESSAGE, MYBLOG_PLAYBACK_CHANGED, noteActiveDevice } from '@lib/spotifyPlayback'
import { closeYouTubePlayer, getActiveProvider, getTrackLiked, getYouTubeNowPlaying, listDevices, play, providerStore, sendPlaybackMode, sendPlayerCommand, setTrackLiked, transferPlayback, tryPlayYouTubeTrack } from './provider'
import { rememberSpotifyLibraryProbe, rememberSpotifyTransportProbe } from '@lib/spotifyCapability'
import { readLivePlayback } from '@components/member/lyrics/playback.api'
import { jumpToQueueIndex } from '@components/member/lyrics/queueJump'
import { confirmTransport } from './confirmTransport'
import { playbackOwnership } from './ownership'
import { playbackQueue, withoutQueueItems, withQueueReplaced } from './queue'
import { cachedUri, prefetchUris, rememberSpotifyUri, resolveTail, resolveUri } from './uris'

/** How the last play/transport attempt ended, as ONE sentence the forms render verbatim. */
export interface SessionNotice {
  tone: 'info' | 'degraded' | 'error'
  message: string
  /**
   * Present on failure — the shipped taxonomy, never a new string.
   *
   * `'no-active-device'` joins it in ARCH-playback-authority-convergence Step 3.
   * It is not a `PlayFailure` reason (the play ladder answers a missing device by
   * raising this tab as one, so it never surfaces there) but it IS a transport
   * one, and surfaces branch on `reason` to decide whether to offer a retry.
   */
  reason?: PlayFailure['reason'] | 'no-active-device'
  /**
   * The row whose START failed, for 다시 시도. Absent on every other failure: after a
   * failed pause, seek or skip, "retry" would restart a song nobody asked to restart.
   */
  retryItemId?: string
}

/**
 * Something is playing that is NOT one of our queue rows — started from an album
 * page, another surface, the phone, a speaker, anywhere.
 *
 * This exists because the RFC's own non-goal says it must: *"the Buckit list is
 * authoritative for what we enqueued; **Spotify is authoritative for what is
 * playing**"*. Step 6 shipped only the first half — the panel could describe
 * nothing but playback it had started itself, so the owner found (2026-08-03) that
 * playing an album had no relationship to the queue and that the panel could not
 * control whatever was actually sounding.
 *
 * Being outside the queue never disables transport. A player that can see what is
 * playing but refuses to pause it is the bug, not the feature.
 */
export interface ExternalNowPlaying {
  title: string | null
  artist: string | null
  /** Artwork from the same live read; client-only and safe to mirror across tabs. */
  albumCoverUrl: string | null
  /** Spotify track id, so a later queue read can still match it to a row. */
  spotifyTrackId: string | null
  /**
   * Spotify album id — carried through so 앨범 정보 works for playback that never
   * touched our queue (started elsewhere, so there is no `BoardAlbum` row and
   * thus no DB album id). Resolved via the existing `resolveDbAlbumId`
   * (`@lib/spotifyCatalog`, `by-spotify`) rather than a new lookup.
   */
  spotifyAlbumId: string | null
  deviceName: string | null
}

export type CapabilityTier = 'full' | 'fallback'
export type LikedState = 'unknown' | 'loading' | 'liked' | 'unliked' | 'scope-missing'
export type ReconnectState = boolean
export type PlaybackModeCommand =
	{ kind: 'shuffle', on: boolean } |
	{ kind: 'repeat', mode: RepeatMode } |
	{ kind: 'volume', percent: number }

export interface PlaybackSessionState {
  /** The row we believe is sounding, by `review_bucket_items.id`. Null = nothing started. */
  currentItemId: string | null
  /**
   * Set when live playback could NOT be matched to a queue row. Mutually exclusive
   * with `currentItemId` — the panel renders whichever is present, and the transport
   * behaves identically either way.
   */
  external: ExternalNowPlaying | null
  playing: boolean
  /** Position anchor, shared with the lyrics viewer (`@lib/clockEstimate`). */
  anchor: ClockAnchor | null
  durationMs: number | null
  /** Which rung produced sound, and whether the caller must say it is quality-limited. */
  rung: PlayRung | null
  degraded: boolean
  device: PlaybackDevice | null
  capabilityTier: CapabilityTier
  /**
   * Spotify answered a command with "no active device" and none has appeared
   * since (E1). RECOVERABLE, and deliberately NOT `capabilityTier: 'fallback'`:
   * the tier is a durable statement about the account, this is a statement about
   * the world right now. Folding the two is what left a member whose phone had
   * simply gone to sleep with a dead transport until they reloaded the page.
   *
   * Cleared by anything that proves a device exists — a successful command, a
   * live read that finds playback, a device list with an entry in it.
   */
  noActiveDevice: boolean
  devices: PlaybackDevice[] | null
  activeDeviceId: string | null
  shuffle: boolean | null
  repeat: RepeatMode | null
  volumePercent: number | null
  liked: LikedState
  reconnect: ReconnectState
  /** One sentence about the last attempt. Cleared on the next successful action. */
  notice: SessionNotice | null
  /**
   * OPS-project-stabilization Step 2A (finding A2). Nothing is known to be playing,
   * the read that should have said what is kept failing for a reason asking again
   * could fix, and the bounded retry is spent. Lets the Global Player offer
   * "다시 시도" instead of rendering nothing, which reads as "nothing is playing".
   * This tab's own fact — it is not broadcast, because a mirror never reads.
   */
  discoveryFailed: boolean
  /** A play call that CANNOT coalesce is in flight — the forms disable rather than double-fire. */
  busy: boolean
  /**
   * The row a ▶ is starting and that has not sounded yet. Set the moment `playFrom`
   * begins, cleared by every way it ends.
   *
   * OPS-project-stabilization Step 2A, 2026-10-09: the bar appears on `currentItemId`,
   * which is written only after `play()` returns. On a cold start `play()` holds rung
   * 1's 404, the SDK download, the device's `ready` and the PUT, so the press showed
   * nothing for that whole time. This lets the bar answer the press at once, saying it
   * is getting ready rather than claiming the song plays. This tab's own fact, not
   * broadcast: a mirror learns the outcome, not the attempt.
   */
  pendingItemId: string | null
  /**
   * A ▶ on an album or track is starting and its queue rows do not exist yet — the
   * title the press named ('' when it named none). Covers the queue replace round
   * trip before `playFrom` can set `pendingItemId`, which then takes over.
   */
  pendingLabel: string | null
  /**
   * A COALESCING transport command (⏮ ⏯ ⏭, seek, a mode) is in flight.
   *
   * Split out of `busy` by ARCH-playback-authority-convergence Step 3. The two say
   * different things to the UI and it matters: `busy` means "do not offer this",
   * `transportBusy` means "this is in the air, and pressing again is fine — the
   * session will remember your press". Leaving them merged is what made ⏭⏭ advance
   * one track, because `busy` disabled the button the second press needed.
   *
   * Machinery that must NOT race a transport command still reads both — see
   * `reissueFromCurrent`, which steps aside for either.
   */
  transportBusy: boolean
  /** Only the owner owns the in-page SDK device and writes playback state. */
  isOwner: boolean
  ownerPresent: boolean
  /** The rung on which the owning tab last produced sound. */
  ownerRung: PlayRung | null
}

/**
 * A mutation a mirror tab may ask the owner to perform on its behalf.
 *
 * ARCH-playback-authority-convergence Step 1 added `mode` and `transfer`. Before
 * it, `setMode()` and `transferTo()` simply did not consult `gate()` at all — so a
 * mirror tab whose Global Player transport was disabled could still change shuffle,
 * repeat and volume, and could move the device. The worst shape was "이 브라우저":
 * it raises an in-page SDK device in whichever tab runs it, so a mirror running it
 * produced a SECOND SDK device while the lease stayed in the other tab — exactly
 * the state ownership exists to make impossible.
 *
 * `transfer` deliberately carries no `raiseInPageFirst`. Raising THIS tab as the
 * device is inherently local — forwarding it to the owner would raise the wrong
 * tab — so that path takes the lease outright instead (see `transferTo`).
 */
type SessionCommand =
	| { kind: 'play-at', itemId: string } |
	{ kind: 'toggle-play' } |
	{ kind: 'seek', positionMs: number } |
	{ kind: 'next' } |
	{ kind: 'previous' } |
	{ kind: 'mode', cmd: PlaybackModeCommand } |
	/** `keepPaused` is absent from a tab older than the field: the transfer then plays, as it did. */
	{ kind: 'transfer', deviceId: string, keepPaused?: boolean } |
	/**
	 * "기기 다시 찾기". A mirror lists devices for its own picker perfectly well,
	 * but the RECOVERY is the owner's to make: `noActiveDevice` is broadcast
	 * owner→mirror and a non-owner's `patch` is not broadcast back, so a mirror
	 * clearing its own copy is overwritten by the owner's next patch and the owner
	 * never learns a device appeared. Forwarding is what makes the button honest.
	 */
	{ kind: 'refresh-devices' } |
	/**
	 * A tap on a row of SPOTIFY's own queue (the lyrics viewer's 대기열 screen) —
	 * not the Playback Bucket, which `play-at` covers. It carries its payload
	 * because the target list is Spotify's and this session cannot reconstruct it.
	 */
	{ kind: 'queue-jump', items: QueueEntry[], index: number, context: JumpContext | null }

/**
 * What describes THIS TAB and is not sent to the others. Every other key describes
 * Spotify and is shared: a new key of `PlaybackSessionState` that is neither listed
 * here nor sent and applied below is a type error. `external` and `noActiveDevice`
 * are shared so a mirror neither looks empty while the owner shows a song nor offers
 * a transport the owner knows is dead; `activeDeviceId` so that a tab left alone
 * still knows where the sound is.
 */
type TabOnlyKey =
	'capabilityTier' | 'devices' | 'liked' | 'reconnect' | 'discoveryFailed' |
	'busy' | 'pendingItemId' | 'pendingLabel' | 'transportBusy' |
	'isOwner' | 'ownerPresent' | 'ownerRung'
type SharedSessionState = Omit<PlaybackSessionState, TabOnlyKey>
/** `performance.now()` differs per document, so the anchor crosses in epoch time. */
type BroadcastSessionState = Omit<SharedSessionState, 'anchor'> & {
  anchor: { ms: number, anchorEpochMs: number } | null
}

const EMPTY: PlaybackSessionState = {
  currentItemId: null,
  external: null,
  playing: false,
  anchor: null,
  durationMs: null,
  rung: null,
  degraded: false,
  device: null,
  capabilityTier: 'fallback',
  noActiveDevice: false,
  devices: null,
  activeDeviceId: null,
  shuffle: null,
  repeat: null,
  volumePercent: null,
  liked: 'unknown',
  reconnect: false,
  notice: null,
  discoveryFailed: false,
  busy: false,
  pendingItemId: null,
  pendingLabel: null,
  transportBusy: false,
  isOwner: false,
  ownerPresent: false,
  ownerRung: null,
}

const initialOwnership = playbackOwnership.getSnapshot()
let current: PlaybackSessionState = {
  ...EMPTY,
  isOwner: initialOwnership.isOwner,
  ownerPresent: initialOwnership.ownerPresent,
}
const listeners = new Set<() => void>()

function emit(): void {
  for (const cb of listeners) cb()
}

/**
 * ARCH-playback-authority-convergence Step 2 — the queue execution invariant's
 * state. Declared here, ahead of `patch()` rather than beside the block that owns
 * it further down, because `patch()` re-bases the signature on a row change.
 *
 * `issuedTail` is the tail signature Spotify is believed to be executing;
 * `queueDirty` says a future-tail mutation is not represented in it yet. See the
 * block header at `futureTailSignature` for what any of that means.
 */
let issuedTail: string | null = null
let queueDirty = false
let reissueTimer: ReturnType<typeof setTimeout> | null = null
/**
 * How many times a reissue may step aside for an in-flight play/transport before
 * giving up on THIS attempt. Bounded because `play()`/`sendPlayerCommand()` carry
 * no abort signal: a hung provider request leaves `busy` set with nothing to clear
 * it, and an uncapped re-arm would leave a timer firing forever in a tab nobody is
 * looking at. Giving up loses nothing — the debt stands, and the next member edit
 * or resume tries again.
 */
const QUEUE_REISSUE_BUSY_TRIES = 8
let reissueBusyTries = 0

// External-watch state (OPS-project-stabilization Step 2A, OQ2). Declared here for
// the same reason as the block above: `patch()` re-decides the timer. The block
// that owns it is at `armExternalWatch`.
const externalWatchers = new Set<symbol>()
const idleWatchers = new Set<symbol>()
let externalWatchTimer: ReturnType<typeof setTimeout> | null = null
let externalWatchFailures = 0
let externalWatchBlocked = false
let externalWatchReading = false
let externalPausedSinceMs: number | null = null
let playbackSignalRun = 0
let lastSignalReadMs = Number.NEGATIVE_INFINITY

function patch(p: Partial<PlaybackSessionState>): void {
  const previousItemId = current.currentItemId
  current = { ...current, ...p }
  if (current.isOwner)
    current = { ...current, ownerRung: current.rung }
  // ARCH-playback-authority-convergence Step 2. Spotify's executing list advances
  // in lockstep with ours at every natural boundary, so when the current row moves
  // the tail it is executing is exactly the tail we can now see — re-base the
  // signature or the very next store write (the completed row's own DELETE) would
  // read as a member edit and reissue for nothing. Skipped while a reissue is still
  // owed: that debt survives a track change, and clearing it here would drop a
  // mutation the member made while paused.
  if (current.currentItemId !== previousItemId && !queueDirty)
    rebaseIssuedTail()
  armExternalWatch()
  emit()
  if (current.isOwner)
    broadcastState()
}

/**
 * Bumped by every LOCAL, authoritative write — a command WE issued and got an ok
 * back for (`playFrom`, `togglePlay`, `advance`, `onRemoved`). NOT bumped by
 * `adoptLive`'s own patch, which is a READ, not an action.
 *
 * This is the fix for the race the RFC's own Step 6b decisions log left open
 * ("our own transport races its own adoption... owner decision pending"):
 * `MYBLOG_PLAYBACK_CHANGED` fires the instant our command is ACKNOWLEDGED, but
 * `adoptLive()`'s subsequent `GET /me/player` can still land inside Spotify's
 * ack→apply window and read the PREVIOUS state — a stale answer arriving after
 * a fresher local write. Rather than guess how wide that window is (this RFC's
 * own rule: constants are measured, not guessed), a read simply discards itself
 * if a newer authoritative write happened while it was in flight — correct at
 * any window width, including one that varies per request.
 */
let localWriteSeq = 0
let lastLocalWriteMs = Number.NEGATIVE_INFINITY
let adoptionGeneration = 0
let liveSync: Promise<void> | null = null

/**
 * The tab that may turn a Spotify read into session state — the owner, or any tab
 * while nobody owns playback. `adoptLive()` has always used exactly this rule; it
 * is named here because the boundary check now uses it too (finding A3).
 */
function isReader(): boolean {
  return current.isOwner || !current.ownerPresent
}

// ── initial-discovery recovery (OPS-project-stabilization Step 2A, finding A2) ──
// Home entry reads once. If that read FAILS — a network blip, a cold token route,
// a 429 — and nothing is known to be playing, the member used to see no player and
// no lyrics entry until they happened to switch tabs or windows. These delays buy a
// same-page recovery without becoming the polling D28 forbids:
//   · it starts only from a failed read, never from a successful one — an `idle`
//     answer is an answer, and it is never re-asked here;
//   · it is finite: three reads, about 22 s, then it stops and says so
//     (`discoveryFailed`) and leaves the next attempt to the member;
//   · it stops at the first answer of any kind, the moment anything is known to be
//     playing, and while the page is hidden (the lifecycle's visibility read takes
//     over on return, with a fresh budget, 1:1 with that event).
// Observing a change in playback that was read SUCCESSFULLY (an external skip) is a
// different question — OQ2 — answered by the external watch (`armExternalWatch`).
export const DISCOVERY_RETRY_DELAYS_MS = [2_000, 5_000, 15_000] as const
let discoveryRetryTimer: ReturnType<typeof setTimeout> | null = null

function clearDiscoveryRetry(): void {
  if (discoveryRetryTimer !== null) {
    clearTimeout(discoveryRetryTimer)
    discoveryRetryTimer = null
  }
}

function nothingKnown(): boolean {
  return current.currentItemId == null && current.external == null
}

function afterDiscoveryRead(live: LivePlayback | null, attempt: number): void {
  // Superseded, stale or YouTube: someone fresher owns the answer.
  // Any answer clears the debt inside `adoptLive()` itself.
  if (live == null || live.state !== 'unavailable')
    return
  if (!live.retryable || !nothingKnown())
    return
  clearDiscoveryRetry()
  if (attempt >= DISCOVERY_RETRY_DELAYS_MS.length) {
    patch({ discoveryFailed: true })
    return
  }
  discoveryRetryTimer = setTimeout(() => {
    discoveryRetryTimer = null
    if (document.visibilityState === 'hidden' || !nothingKnown() || getActiveProvider() === 'youtube' || !isReader())
      return
    void runLiveSync(attempt + 1)
  }, DISCOVERY_RETRY_DELAYS_MS[attempt])
}

/**
 * BUG-26(a): true when the row currently anchored by `currentItemId` was matched
 * against a track id that more than one queue row shares (D8 legally allows
 * duplicate tracks in the queue, and Spotify's API gives no occurrence-instance id
 * to tell them apart). Set/cleared only where identity is actually (re)established:
 * `playFrom()` clears it (a direct index-based play is certain by construction),
 * `adoptLive()`'s track-id match sets it whenever more than one row still shares
 * the matched track — even across reads that keep landing on the same row via
 * continuity, since the duplicate coexisting is what makes the NEXT transition
 * away untrustworthy, not just this one. Consulted only by `adoptLive()`'s delete
 * gate — see BUG-26 there.
 */
let anchorAmbiguous = false

/**
 * BUG-23: `replaceQueueAndPlay()` chains onto this so a second ▶ press waits for
 * an in-flight one to fully settle (write AND play) before it starts. The
 * snapshot race described below belonged to the client-side rewrite that
 * ARCH-playback-queue-atomic-replace removed; the chain stays because two
 * overlapping presses still race their `playFrom(0)` and their tree writes, and
 * the later press must be the one that lands. Historically: two overlapping presses — the
 * untested double-click race `AlbumOverlay.tsx`'s own comment already accepted —
 * each snapshot the SAME pre-press tree, so the second press's own diff wrongly
 * includes rows the first press had already added; `playFrom(0)` then names the
 * FIRST press's track as current no matter which press actually landed last. A
 * narrower fix that only guards the final `authoritativePatch` (this bug's
 * original recommendation in `ARCH-album-card-contract-and-composition.md` §19)
 * does NOT close this — confirmed by a delayed-promise regression test — because
 * the corruption happens upstream, in the snapshot itself. `.catch()` before
 * chaining so one press's rejection never wedges every later press behind it.
 */
let replaceChain: Promise<unknown> = Promise.resolve()

/**
 * Run a queue replace behind every replace already queued — a ▶ press AND an Undo.
 * Each is one request now, but two answers can still arrive out of order, and the
 * last `setTree` wins: an Undo answered after a newer ▶ committed would show rows
 * the server already deleted. Serializing them makes the screen's last write the
 * server's last commit.
 */
function enqueueReplace<T>(run: () => Promise<T>): Promise<T> {
  const settled = replaceChain.catch(() => undefined).then(run)
  replaceChain = settled
  return settled
}
let capabilityInflight: Promise<void> | null = null
let likedTrackId: string | null = null
let libraryBusy = false
let playbackChangeAdoption: Promise<LivePlayback | null> | null = null

/**
 * Latest-intent coalescing for the commands a member can issue faster than
 * Spotify can answer (E2, E3).
 *
 * What this replaces: `if (modeBusy) return null` and `if (current.busy) return
 * null`, both of which SILENTLY discarded the press. That is the failure mode
 * this step exists to end — a press that does nothing must never look like a
 * press that did something. A ⏭⏭ double-tap lost the second skip; a volume drag
 * lost every value issued during the in-flight request, including the last one,
 * so the slider settled visually on 40 while the speaker stayed at 70.
 *
 * The rule, per key: run the first intent immediately; while it is in flight keep
 * exactly ONE pending intent, the most recent. On settle, run it.
 *
 * Why "keep the latest" is right for both shapes, which look opposite:
 *   · volume — the intents are values, and only the last value is wanted. Depth 1
 *     gives last-write-wins for free, and bounds a 60-event drag to 2 requests.
 *   · ⏭⏭ — the intents are steps, and each one is discrete. The first runs, the
 *     second is remembered and then runs, so two presses advance two tracks.
 *
 * Keys are per command FAMILY so a volume drag cannot swallow a shuffle toggle.
 *
 * **What depth 1 still drops, stated plainly** (review was right that the two
 * bullets above read as though nothing is lost): inside the `'transport'` family
 * the pending slot holds ONE intent, and ⏭ → ⏯ → ⏭ therefore loses the ⏯ — a
 * different command, not a repeat, which is the same "a press that does nothing"
 * shape this step exists to end. It is not fixed here because the alternative is
 * worse: giving ⏯ and ⏭ separate keys lets them run concurrently, and they are
 * two writers over one playhead. A five-press mash likewise advances two, not
 * five. Both are bounded and both are strictly better than the shipped
 * behaviour — every press during a flight was discarded — but neither is "every
 * press lands", and a later step that wants that needs an ordered queue with a
 * single in-flight slot, not a bigger pending slot.
 * Callers that cannot coalesce (playAt, queue-jump, replace, transfer) are not
 * routed through here at all — they keep `state.busy` and render disabled.
 *
 * The pended caller gets `null`, which every call site already handles: it is the
 * same value a mirror tab's forwarded command returns.
 */
type IntentKey = 'transport' | 'seek' | 'mode:shuffle' | 'mode:repeat' | 'mode:volume'
const intentInFlight = new Set<IntentKey>()
const intentPending = new Map<IntentKey, { run: () => Promise<unknown>, atMs: number }>()

/**
 * A remembered ⏮ ⏯ ⏭ or seek older than this is dropped, with the failure sentence:
 * behind a command that stalled until its timeout, it would move the player seconds
 * after the press. Modes are exempt — a late volume is still the volume asked for.
 */
const PENDING_INTENT_MAX_AGE_MS = 3_000

async function coalesced<T>(key: IntentKey, run: () => Promise<T>): Promise<T | null> {
  if (intentInFlight.has(key)) {
    intentPending.set(key, { run, atMs: performance.now() })
    return null
  }
  intentInFlight.add(key)
  patch({ transportBusy: true })
  try {
    const result = await run()
    // Drain in a loop rather than recursing: a member who keeps dragging while the
    // drain runs adds another pending intent, and the last one must still land.
    for (;;) {
      const next = intentPending.get(key)
      if (!next)
        return result
      intentPending.delete(key)
      if (!key.startsWith('mode:') && performance.now() - next.atMs > PENDING_INTENT_MAX_AGE_MS) {
        authoritativePatch({ notice: noticeForCommand({ ok: false, reason: 'transient' }) })
        return result
      }
      // Deliberately NOT returned to this caller — its own intent already ran and
      // its outcome is what it asked about. The drained one belongs to the press
      // that was pended, which was told `null` at the time.
      await next.run()
    }
  }
  finally {
    intentInFlight.delete(key)
    intentPending.delete(key)
    if (intentInFlight.size === 0)
      patch({ transportBusy: false })
  }
}

/** Reset between tests — the coalescer is module state like every other let above. */
export function __resetPlaybackIntents(): void {
  intentInFlight.clear()
  intentPending.clear()
}

/**
 * May a command that CANNOT coalesce be offered right now?
 *
 * Step 3 split `busy` in two, and the split has a trap review caught: `busy` used
 * to be set by transport as well, so `disabled={state.busy}` on ▶ / 전체재생 /
 * 다시 시도 / a lyrics queue-row jump also kept those from running across a ⏭.
 * Once transport stopped setting it, every one of those predicates silently
 * stopped protecting anything — and each of those actions issues its own
 * `play({uris})`, so two writes could race over one player, with the session
 * having already recorded one of them as current.
 *
 * The rule is asymmetric on purpose and both halves matter:
 *   · coalescing commands (⏮ ⏯ ⏭, seek, modes) stay PRESSABLE while busy — that
 *     is E2 itself, and disabling them here would put ⏭⏭ straight back;
 *   · everything else renders DISABLED while ANY player command is in flight.
 *
 * Takes the two fields structurally rather than `PlaybackSessionState` so the
 * lyrics viewer can import it without importing the 600-line panel — the same
 * reason `canControlPlayback` lives in `ownership.ts` since Step 1.
 */
export function nonCoalescingBlocked(state: { busy: boolean, transportBusy: boolean }): boolean {
  return state.busy || state.transportBusy
}

/**
 * Does anything own the player right now — coalescing or not?
 *
 * `own` excludes the caller's OWN in-flight intent. The deferred resume runs
 * INSIDE the `'transport'` intent (⏯ is what pays the debt), so a predicate that
 * counted it would have the resume step aside for itself and never reissue —
 * a self-deadlock that reads as "the paused edit was silently dropped".
 */
function playerCommandInFlight(own?: IntentKey): boolean {
  if (current.busy)
    return true
  for (const key of intentInFlight) {
    // Modes are excluded, and review is right that they must be: shuffle, repeat
    // and volume touch neither the playhead nor the tail, so a reissue cannot
    // race them — but `reissueFromCurrent` gives up after a bounded number of
    // busy waits and says NOTHING when it does. Counting a volume drag here
    // meant dragging the slider for ~2.4s silently cancelled the reissue, and
    // the visible order stopped being the order that plays until the next edit.
    if (key.startsWith('mode:'))
      continue
    if (key !== own)
      return true
  }
  return false
}

/**
 * Spotify just proved a device exists. Clears the recoverable half of the
 * capability split; never touches `capabilityTier`, which is the durable half.
 */
function deviceSeen(): void {
  // #8: a mirror must not clear its own copy. The flag arrives by broadcast from
  // the owner, and a non-owner's `patch` is not broadcast — so a mirror clearing
  // it locally would be silently overwritten by the owner's next patch, and the
  // owner would never learn a device had appeared. `refreshDevices` forwards
  // instead, and the truth comes back the way it came.
  if (!current.isOwner && current.ownerPresent)
    return
  if (!current.noActiveDevice)
    return
  // Clear the SENTENCE too, not just the flag. Leaving it would re-enable the
  // transport underneath an alert still reading "재생 중인 기기가 없어요" — the
  // recovery working and the UI denying it.
  const stale = current.notice?.reason === 'no-active-device'
  patch(stale ? { noActiveDevice: false, notice: null } : { noActiveDevice: false })
}
/** Set when an event arrives while a reconcile is in flight — see `reconcileFromEvent`. */
let adoptionDirty = false

const RECONNECT_FLAG = 'np-spotify-reconnect'

function readReconnectFlag(): boolean {
  try {
    return sessionStorage.getItem(RECONNECT_FLAG) === '1'
  }
  catch {
    return false
  }
}

function writeReconnectFlag(on: boolean): void {
  try {
    if (on)
      sessionStorage.setItem(RECONNECT_FLAG, '1')
    else sessionStorage.removeItem(RECONNECT_FLAG)
  }
  catch { /* private mode — the hint just doesn't persist */ }
}

function authoritativePatch(p: Partial<PlaybackSessionState>): void {
  localWriteSeq += 1
  // Only what a late answer could undo: a notice alone changes nothing on screen.
  if ('playing' in p || 'currentItemId' in p || 'anchor' in p)
    lastLocalWriteMs = performance.now()
  patch(p)
}

function broadcastState(): void {
  // `performance.now()` has a different origin in every document. Convert the
  // anchor wall time to epoch time before it crosses the tab boundary.
  const anchor = current.anchor ?
    {
        ms: current.anchor.ms,
        anchorEpochMs: Date.now() - (performance.now() - current.anchor.wallMs),
      } :
    null
  const state: BroadcastSessionState = {
    currentItemId: current.currentItemId,
    external: current.external,
    playing: current.playing,
    anchor,
    durationMs: current.durationMs,
    rung: current.rung,
    degraded: current.degraded,
    device: current.device,
    noActiveDevice: current.noActiveDevice,
    activeDeviceId: current.activeDeviceId,
    shuffle: current.shuffle,
    repeat: current.repeat,
    volumePercent: current.volumePercent,
    notice: current.notice,
  }
  playbackOwnership.post({ type: 'state', state })
}

function applyBroadcastState(payload: unknown): void {
  const state = payload as BroadcastSessionState
  // `performance.now()` has a different origin in every document. Rebuild the
  // sender's epoch anchor in this document's performance timeline.
  const anchor = state.anchor ?
    {
        ms: state.anchor.ms,
        wallMs: performance.now() - (Date.now() - state.anchor.anchorEpochMs),
      } :
    null
  const shared: SharedSessionState = {
    currentItemId: state.currentItemId,
    external: state.external,
    playing: state.playing,
    anchor,
    durationMs: state.durationMs,
    rung: state.rung,
    degraded: state.degraded,
    device: state.device,
    noActiveDevice: state.noActiveDevice ?? false,
    activeDeviceId: state.activeDeviceId ?? null,
    shuffle: state.shuffle,
    repeat: state.repeat,
    volumePercent: state.volumePercent,
    notice: state.notice,
  }
  patch({ ...shared, ownerRung: state.rung })
}

async function gate(command: SessionCommand): Promise<boolean> {
  // Ownership decides who owns the SDK device and issues transport. It never
  // decides who may read or edit the queue: the queue is `bucketStore`'s
  // projection and stays fully interactive in every tab.
  if (current.isOwner)
    return true
  if (current.ownerPresent) {
    // Forward to the owner whatever rung it is on. Forwarding never raises a
    // second SDK device — that is the thing ownership exists to prevent — it
    // just asks the tab that already holds the device to act. Gating the
    // forward on rung would silently drop the command in every state where the
    // rung is not yet known: `advance()` resets `rung` to null when the queue
    // empties, so two tabs where one has played and stopped would leave the
    // other's drop doing nothing at all, in either tab. The rung decides what
    // this tab may OFFER (see `canControlPlayback`), not what it may ask for.
    playbackOwnership.post({ type: 'command', cmd: command })
    return false
  }
  return playbackOwnership.ensureOwner()
}

/** The queue, live off the shared store. Never cached here — see the header. */
function queueRows(): BoardAlbum[] {
  return playbackQueue().items
}

function rowIndex(itemId: string | null): number {
  if (!itemId)
    return -1
  return queueRows().findIndex(r => r.itemId === itemId)
}

/** A row is playable only if it carries a track id — the server guarantees it, but a bad row must not crash a play. */
function trackIdsFrom(rows: BoardAlbum[]): string[] {
  return rows.flatMap(r => (r.trackId ? [r.trackId] : []))
}

/**
 * The same rows, but keeping each track id BOUND to the membership it came from.
 *
 * `trackIdsFrom` throws the correspondence away, which is fine for the prefetch
 * (it only warms a cache) and was catastrophic for the play path — see
 * `resolveTail`'s own header and `playFrom` below.
 */
function tailRowsFrom(rows: BoardAlbum[]): TailRow[] {
  return rows.flatMap(r => (r.trackId ? [{ itemId: r.itemId, trackId: r.trackId, spotifyUri: r.spotifyUri ?? null }] : []))
}

/**
 * Warm the queue's URIs: take what the payload already names, resolve only the rest.
 *
 * ARCH-playback-queue-atomic-replace: playback rows carry `spotifyUri`, so seeding
 * the cache from them first leaves `prefetchUris` nothing to ask in the steady
 * state, and every cache-only reader (`rowForSpotifyTrack`, the lyrics viewer)
 * matches a row nobody resolved. Seeding is synchronous, so a read that follows
 * this call already sees it.
 */
function warmQueueUris(rows: BoardAlbum[] = queueRows()): Promise<void> {
  for (const r of rows) {
    if (r.trackId)
      rememberSpotifyUri(r.trackId, r.spotifyUri)
  }
  return prefetchUris(trackIdsFrom(rows))
}

function noticeForFailure(f: PlayFailure): SessionNotice {
  // `play()` already wrote one Korean sentence per reason. Re-wording them here
  // would fork the copy and is exactly what the RFC forbids ("none becomes a
  // generic 재생 실패"), so the message passes through untouched.
  return { tone: 'error', message: f.message, reason: f.reason }
}

/**
 * Transport failures, unlike play failures, carry NO sentence — `PlayerCommandOutcome`
 * is `reason` only. So the copy has to come from somewhere, and the somewhere is the
 * shipped player bar (`NowPlaying.handleControlFailure`), verbatim. Writing a fresh
 * sentence here would put two different messages on the same failure depending on
 * which surface the member happened to be looking at.
 */
function noticeForCommand(r: Exclude<PlayerCommandOutcome, { ok: true }>): SessionNotice {
  if (r.reason === 'no-capability')
    return { tone: 'error', message: '이 계정이나 기기에서는 조작할 수 없어요', reason: 'no-capability' }
  // Step 3 — a SEPARATE sentence, because the member's next action is different.
  // "이 계정에선 안 돼요" is a dead end; this one names the thing that fixes it.
  if (r.reason === 'no-active-device')
    return { tone: 'error', message: '재생 중인 기기가 없어요. Spotify 앱에서 재생을 시작해 주세요', reason: 'no-active-device' }
  if (r.reason === 'token')
    return { tone: 'error', message: '조작하지 못했어요. 잠시 후 다시 시도해 주세요', reason: 'token' }
  return { tone: 'error', message: '조작하지 못했어요. 잠시 후 다시 시도해 주세요', reason: 'transient' }
}

/**
 * Play the tail starting at `index`, and adopt it as the current item.
 *
 * ALWAYS the whole tail: `uris` REPLACES Spotify's context, so sending a lone track
 * would silently discard every queued row after it (`queueJump.ts` protects the same
 * property and says so in the same words).
 */
/**
 * `confirmRemote: false` where the device was demonstrably playing a moment ago (a
 * natural advance, ⏮) — see `PlayOptions`. A fresh press keeps the default.
 */
async function playFrom(index: number, opts?: PlayOptions, offerRetry = true): Promise<PlayOutcome | null> {
  try {
    return await playFromIndex(index, opts, offerRetry)
  }
  catch (e) {
    // Every return path clears `pendingItemId`; a throw must not leave the bar
    // saying "getting ready" for a press that is over.
    if (current.pendingItemId !== null)
      authoritativePatch({ busy: false, pendingItemId: null })
    throw e
  }
}

async function playFromIndex(index: number, opts: PlayOptions | undefined, offerRetry: boolean): Promise<PlayOutcome | null> {
  const rows = queueRows()
  const head = rows[index]
  if (!head)
    return null
  const startFailed = (f: PlayFailure): SessionNotice =>
    offerRetry ? { ...noticeForFailure(f), retryItemId: head.itemId } : noticeForFailure(f)
  patch({ busy: true, pendingItemId: head.itemId, pendingLabel: null })
  // IDENTITY-ALIGNED (ARCH-playback-authority-convergence Step 1). `resolveTail`
  // used to hand back a filtered `string[]`, so a head that could not resolve made
  // Spotify start at row n+1 while this function went on to record row n as
  // current — session identity and audio disagreeing from the very first note, with
  // nothing anywhere able to notice. The tail now carries its item ids, and what is
  // adopted below is the row that ACTUALLY started.
  const tail = await resolveTail(tailRowsFrom(rows.slice(index)))
  if (tail.resolved.length === 0) {
    const unresolvable: PlayFailure = { ok: false, reason: 'unresolvable', message: '이 곡을 재생할 수 없어요.' }
    authoritativePatch({ busy: false, pendingItemId: null, notice: startFailed(unresolvable) })
    return unresolvable
  }
  const started = tail.resolved[0]
  // The row that will actually start, now that the resolve has said which one.
  if (started.itemId !== head.itemId)
    patch({ pendingItemId: started.itemId })
  const intent: PlayIntent = { kind: 'uris', uris: tail.resolved.map(row => row.uri) }
  const r = await (opts ? play(intent, opts) : play(intent))
  if (!r.ok) {
    // T2: a play failure PRESERVES the queue. Nothing is removed, nothing is
    // reordered — the rows stay exactly as they were and only the notice changes.
    authoritativePatch({ busy: false, pendingItemId: null, notice: startFailed(r) })
    return r
  }
  // AUTHORITATIVE: this is the local action's own confirmed result. `play()` just
  // dispatched `MYBLOG_PLAYBACK_CHANGED` (synchronously, before returning here),
  // which may already have kicked off an `adoptLive()` read — bumping the seq
  // HERE, before that read can land, is what makes it discard itself instead of
  // overwriting this with a stale answer.
  // The row the member pressed could not be resolved, so playback legitimately
  // started somewhere else in their queue. Saying so is the difference between a
  // skipped track and a mysterious one (principle: no silent failures).
  const skippedHead = started.itemId !== head.itemId
  authoritativePatch({
    busy: false,
    pendingItemId: null,
    currentItemId: started.itemId,
    // `currentSpotifyTrackId()` and the cards read this first: left set, a song
    // followed from outside the queue keeps its name until the next read.
    external: null,
    playing: true,
    rung: r.rung,
    degraded: r.degraded,
    anchor: r.anchor ?? { ms: 0, wallMs: performance.now() },
    durationMs: null,
    // Rung 2 MUST say it is degraded — the shipped ladder makes that the caller's
    // obligation and both forms are callers. `IN_PAGE_MESSAGE` is that sentence.
    notice: skippedHead ?
      { tone: 'info', message: '이 곡은 재생할 수 없어 다음 곡부터 재생해요' } :
      r.degraded ? { tone: 'degraded', message: IN_PAGE_MESSAGE } : null,
  })
  // A direct, index-based play is certain by construction — there is no guessing
  // involved, so any ambiguity carried over from a prior track-id match no longer
  // applies.
  anchorAmbiguous = false
  // What Spotify is executing is, by construction, the visible tail from `index`.
  // Any reissue debt that built up before this play is settled by the play itself.
  rebaseIssuedTail()
  scheduleBoundaryCheck()
  return r
}

// ── ARCH-playback-authority-convergence Step 2 — the queue execution invariant ──
//
// INVARIANT: *the order visible in the Playback Bucket is the order that plays next.*
//
// It did not hold before this. `playFrom` issues `play({kind:'uris', …})` once, and
// from that instant Spotify owns a frozen copy of the list; every later reorder,
// delete and append reached the tree, the store and the screen, and reached the
// player never. A member could drag a track to the top, watch the row move, and hear
// the old order play out to the end.
//
// The execution model is the RFC's option B: on a future-tail mutation, REISSUE
// `[current, …newTail]` and seek the playhead back to where it was. It is the only
// candidate that behaves identically on rung 1 (Connect remote — what the owner
// actually uses, and where there is no push signal at all) and rung 2. The rejected
// alternatives are recorded in the RFC: one-track-at-a-time app-controlled
// continuation turns a missed boundary into silence and breaks Spotify-side
// repeat/shuffle, and Spotify's native queue API has neither reorder nor delete so
// it cannot represent this queue at all.
//
// The reissue costs a brief (~200–400ms) restart of the sounding track, because
// Spotify's `play` has no "replace the tail, keep playing" form. That is OQ1, and
// the owner answered it on 2026-08-30: accept the glitch, apply every mutation
// live. The alternative — letting reorder and delete take effect only from the next
// track — silently breaks the very invariant this step exists to establish.
//
// Two things keep the glitch off the common path: only the rows AFTER the current
// one are in the signature (reordering already-played rows is free), and a reissue
// while PAUSED is deferred to the next resume rather than performed, since starting
// audio nobody asked for is worse than the wait.

/**
 * Coalescing window for queue mutations, not a protocol constant — nothing about
 * Spotify or the network is being estimated here, so it is not the kind of number
 * this RFC insists on measuring. It exists because one member gesture can land as
 * several store writes (an optimistic reflow, then the refetch a rejected
 * `PUT /reorder` forces; a held arrow key stepping a row down one position at a
 * time), and each extra reissue is one extra audible restart. Its only cost is
 * that much latency before the new order is live.
 */
const QUEUE_REISSUE_DEBOUNCE_MS = 300

/**
 * A reissue could not be delivered, so the visible order is — for now — NOT the
 * order that will play. Saying so is the difference between a queue that lies and
 * a queue that admits it (the RFC's own "no silent failures").
 */
const QUEUE_REISSUE_FAILED = '바꾼 순서대로 재생하지 못해요. 잠시 후 다시 시도해 주세요'

/** A takeover that could not move the audio must not move the lease either. */
const TAKEOVER_FAILED = '이 탭에서 재생하지 못했어요. 잠시 후 다시 시도해 주세요'

/**
 * The rows that will play AFTER the current one, as a comparable signature.
 *
 * Null when nothing is anchored to the queue — idle, or `external` playback that
 * our list is not driving. There is no "plays next" for the queue to be
 * authoritative about in either state, so there is nothing to reissue.
 *
 * Rows BEFORE the current one are deliberately excluded: moving or deleting a row
 * the member has already heard cannot change what plays next, and charging them an
 * audible restart for it would be a glitch with nothing bought.
 */
function futureTailSignature(): string | null {
  const i = rowIndex(current.currentItemId)
  if (i < 0)
    return null
  return queueRows().slice(i + 1).map(r => r.itemId).join('\n')
}

function clearReissue(): void {
  reissueBusyTries = 0
  if (reissueTimer !== null) {
    clearTimeout(reissueTimer)
    reissueTimer = null
  }
}

/** Declare the visible tail and the executing tail to be the same list. */
function rebaseIssuedTail(): void {
  issuedTail = futureTailSignature()
  queueDirty = false
  clearReissue()
}

function armReissue(): void {
  clearReissue()
  reissueTimer = setTimeout(() => {
    reissueTimer = null
    // Paused between the mutation and the timer: the debt stays owed and comes due
    // on the next resume (`togglePlay`), which is the deferral OQ1 kept. Ownership
    // is re-checked HERE and not only where the timer was armed, because it can
    // change inside the window — and a mirror that starts writing playback is the
    // state Step 1 exists to forbid.
    if (queueDirty && current.playing && current.isOwner)
      void reissueFromCurrent()
  }, QUEUE_REISSUE_DEBOUNCE_MS)
}

/**
 * The queue changed under us. Called for EVERY write to the shared tree, which is
 * the point: the queue is a projection over `bucketStore` (see `queue.ts`'s header),
 * so subscribing to the store catches reorder, delete, drop-append, album expansion
 * and the Pocket menu at once — where hooking each of the six call sites would leave
 * the seventh, added later, silently outside the invariant.
 */
function onQueueChanged(): void {
  const signature = futureTailSignature()
  if (signature === null) {
    // Nothing queue-anchored is sounding — idle, or `external` playback our list is
    // not driving. Anything owed was owed for a row that is no longer current.
    // `issuedTail` is dropped so a later re-anchor cannot compare against a
    // signature computed for a different row, but the DEBT is left alone: a
    // transient `idle` read must not be able to write off a mutation the member
    // made while paused, and `rebaseIssuedTail` (on the next play we issue) is the
    // only thing entitled to declare the two lists in agreement.
    issuedTail = null
    clearReissue()
    return
  }
  // A mirror never writes playback (Step 1's whole point). Keeping the baseline in
  // step with what it can see means that if this tab later becomes the owner it
  // starts level, rather than firing a reissue for edits the real owner already
  // executed.
  if (!current.isOwner) {
    issuedTail = signature
    queueDirty = false
    return
  }
  if (signature === issuedTail)
    return
  queueDirty = true
  if (current.playing)
    armReissue()
}

/**
 * Reissue `[current, …visible tail]` and put the playhead back.
 *
 * Used by the debounced mutation path, by the deferred resume, and by `takeOver()` —
 * one mechanic, so "what Spotify is executing" can only ever be established one way.
 *
 */
async function reissueFromCurrent(ownIntent?: IntentKey): Promise<boolean> {
  if (!current.isOwner)
    return false
  if (playerCommandInFlight(ownIntent)) {
    // A play or transport call owns the session right now. Reissuing across it
    // would race two writes over one player; wait one window and look again.
    //
    // Reads BOTH busy flags (Step 3): transport stopped setting `busy` when it
    // started coalescing, and gating on `busy` alone would have let a reissue run
    // straight through an in-flight ⏭ — the exact two-writers race this guard
    // exists to prevent, reintroduced by the split rather than by a new call site.
    reissueBusyTries += 1
    if (reissueBusyTries > QUEUE_REISSUE_BUSY_TRIES) {
      reissueBusyTries = 0
      return false
    }
    const tries = reissueBusyTries
    armReissue()
    reissueBusyTries = tries
    return false
  }
  const rows = queueRows()
  const i = rowIndex(current.currentItemId)
  if (i < 0) {
    issuedTail = null
    queueDirty = false
    return false
  }
  const signature = futureTailSignature()
  patch({ busy: true })
  const tail = await resolveTail(tailRowsFrom(rows.slice(i)))
  const head = tail.resolved[0]
  if (!head || head.itemId !== current.currentItemId) {
    // The sounding row would not be the head of the reissue, so issuing it would
    // move the member to a different track to fix an ORDER — a cure worse than the
    // disease. Leave audio alone and leave `issuedTail` where it was, so the next
    // genuine edit tries again; retrying this one on a timer would be the polling
    // loop D28 forbids.
    authoritativePatch({ busy: false, notice: { tone: 'error', message: QUEUE_REISSUE_FAILED, reason: 'unresolvable' } })
    // The debt STANDS. Clearing it here would be worse than the failure: `patch`
    // re-bases the signature on the next row change whenever nothing is owed, so a
    // cleared flag lets the very next natural advance erase the discrepancy and
    // leave `issuedTail` claiming an agreement that never happened — the queue
    // lying permanently, which is the state this notice exists to prevent. No timer
    // is re-armed (that would be the retry loop D28 forbids); the next member edit
    // or resume tries again.
    return false
  }
  // Read the playhead as LATE as possible — after the resolve, immediately before
  // the write that stops it — and deliberately from before the round trip rather
  // than after: the reissue lands a beat later, so this target is a hair early. A
  // few hundred ms of rewind is a re-heard syllable; the same error the other way
  // is a skipped one.
  const resumeMs = Math.max(0, Math.round(positionNow()))
  return issueAndRestore(tail, signature, resumeMs)
}

/** The write half of a reissue: `play` the new list, then put the playhead back. */
async function issueAndRestore(
  tail: Awaited<ReturnType<typeof resolveTail>>,
  signature: string | null,
  resumeMs: number,
): Promise<boolean> {
  // The track is sounding right now; reading it back would only lengthen the
  // accepted restart glitch (OQ1) by the wait.
  const r = await play({ kind: 'uris', uris: tail.resolved.map(row => row.uri) }, { confirmRemote: false })
  if (!r.ok) {
    // Same reasoning as the unresolvable head above: the debt stands, unretried.
    authoritativePatch({ busy: false, notice: noticeForFailure(r) })
    return false
  }
  authoritativePatch({
    busy: false,
    playing: true,
    rung: r.rung,
    degraded: r.degraded,
    anchor: { ms: 0, wallMs: performance.now() },
    // `durationMs` is deliberately KEPT, unlike in `playFrom`: the track did not
    // change, so the duration we already knew is still the right one — and nulling
    // it would drop `adoptLive`'s completion gate onto the row's coarser
    // `durationSec` fallback at exactly the moment the playhead is being restored
    // near the end.
    notice: r.degraded ? { tone: 'degraded', message: IN_PAGE_MESSAGE } : null,
  })
  anchorAmbiguous = false
  issuedTail = signature
  clearReissue()
  // A mutation that landed WHILE the reissue was in flight is still unrepresented.
  // `patch` above cannot have re-based it away (the row did not change), so compare
  // against what we actually issued rather than trusting the flag.
  queueDirty = futureTailSignature() !== signature
  if (queueDirty)
    armReissue()
  if (resumeMs > 0) {
    // The shipped seek — its own re-anchor, its `localWriteSeq` guard and its
    // confirmation read are exactly what a restored position needs, and writing a
    // second seek path here is the "a second play path by accident" risk in its
    // other form.
    await seekTo(resumeMs)
  }
  else {
    scheduleBoundaryCheck()
  }
  return true
}

/**
 * Find the queue row whose track is `spotifyTrackId`, using URIs already resolved
 * by `lib/playback/uris.ts`.
 *
 * Deliberately cache-ONLY (`cachedUri`, never `resolveUri`): matching must not fire
 * a request per row, and an unmatched row simply falls through to the external
 * branch, which is a correct outcome rather than a failure. The panel prefetches the
 * visible queue anyway, so by the time this runs the URIs are usually known.
 *
 * BUG-26(a): the queue intentionally allows duplicate tracks (D8), and Spotify's API
 * gives no occurrence-instance id — so when more than one row shares the live track,
 * there is no signal that tells them apart. `anchorItemId` (the row already believed
 * current) is the only thing that can narrow it: if it is still among the matches,
 * the track simply has not changed under us and it is still that same occurrence.
 * Absent that, this falls back to the first match — a display-only best-effort guess,
 * never a claim of certainty — and callers MUST read `ambiguous` before trusting the
 * result for anything destructive (see `adoptLive()`'s delete gate).
 */
function rowForSpotifyTrack(
  spotifyTrackId: string | null,
  anchorItemId: string | null,
): { row: BoardAlbum | null, ambiguous: boolean } {
  if (!spotifyTrackId)
    return { row: null, ambiguous: false }
  const uri = `spotify:track:${spotifyTrackId}`
  const matches = queueRows().filter(r => r.trackId && cachedUri(r.trackId) === uri)
  if (matches.length === 0)
    return { row: null, ambiguous: false }
  if (matches.length === 1)
    return { row: matches[0], ambiguous: false }
  // Multiple rows share this track. Ambiguity is a property of the QUEUE (a
  // duplicate coexists), not of this one read — it stays true even when continuity
  // picks the same row again, because the next transition AWAY from it is exactly
  // where a wrong guess would otherwise cause a destructive delete.
  const anchored = anchorItemId ? matches.find(r => r.itemId === anchorItemId) : undefined
  return { row: anchored ?? matches[0], ambiguous: true }
}

// `BOUNDARY_BUFFER_MS` is a first-pass estimate (Spotify's own ack→apply lag,
// observed elsewhere in this RFC, plus margin), not a measured constant in the
// Step 7 sense — flagged in the RFC as a follow-up to measure for real. Used both
// by the rung-1 boundary-check scheduler below and, as of BUG-26, as `adoptLive()`'s
// own completion tolerance.
const BOUNDARY_BUFFER_MS = 1_500

/**
 * The anchored row's uri, resolved before a read that compares against it
 * (OPS-project-stabilization Step 2A). A tab promoted from mirror has never
 * warmed it. `resolveUri` joins a resolve the queue-wide prefetch already has in
 * flight, where `prefetchUris` would skip it and return at once. Capped: a slow
 * resolve route must not hold up asking Spotify — past the cap the read goes
 * ahead and the completion delete simply waits for the next one.
 */
const ANCHOR_RESOLVE_CAP_MS = 1_000
async function warmAnchorUri(trackId: string): Promise<string | null> {
  const known = cachedUri(trackId)
  if (known !== undefined)
    return known
  let timer: ReturnType<typeof setTimeout> | undefined
  const cap = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ANCHOR_RESOLVE_CAP_MS)
  })
  try {
    return await Promise.race([resolveUri(trackId), cap])
  }
  finally {
    clearTimeout(timer)
  }
}

/**
 * Ask Spotify what is actually playing and adopt it.
 *
 * ONE read, never a loop — D28 (no polling) is upheld: this runs when the panel
 * opens and when `MYBLOG_PLAYBACK_CHANGED` fires, both of which are 1:1 with a user
 * action or a track boundary.
 *
 * Adoption is deliberately non-destructive to the queue: it changes what the session
 * believes is sounding, never the rows. A track playing from somewhere else does
 * not get appended, removed, or reordered into our list.
 */
/** A single video has no Spotify queue identity or remote device. */
function adoptYouTube(): void {
  if (!current.isOwner)
    return
  const provider = providerStore.getSnapshot()
  const live = getYouTubeNowPlaying()
  if (provider.provider !== 'youtube' || !live)
    return
  const uri = provider.trackId ? cachedUri(provider.trackId) : null
  // Returning to the same Spotify track must reload its library state.
  likedTrackId = null
  patch({
    currentItemId: null,
    external: {
      title: provider.title,
      artist: null,
      albumCoverUrl: null,
      spotifyTrackId: uri?.startsWith('spotify:track:') ? uri.slice(14) : null,
      spotifyAlbumId: null,
      deviceName: 'YouTube',
    },
    playing: live.playing,
    anchor: { ms: live.positionMs, wallMs: performance.now() },
    durationMs: live.durationMs,
    rung: 'in-page',
    degraded: false,
    capabilityTier: 'full',
    noActiveDevice: false,
    device: null,
    devices: null,
    activeDeviceId: null,
    shuffle: null,
    repeat: null,
    volumePercent: null,
    liked: 'unknown',
  })
}

async function adoptLive(seen?: LivePlayback): Promise<LivePlayback | null> {
  if (getActiveProvider() === 'youtube') {
    adoptYouTube()
    return null
  }
  // Adoption is a WRITE to the session, sourced from a Spotify read. Only the owner
  // performs it: if every tab adopted independently they would be two writers racing
  // over one state, each overwriting the other's broadcast with its own slightly
  // older read, and the progress line would jitter between two anchors taken at
  // different instants. A mirror gets the same information for free — the owner
  // broadcasts the adopted state — so the read is not merely redundant, it is
  // harmful. With no owner at all, this tab is the only reader and proceeds.
  if (!isReader())
    return null

  // The row this tab believes is sounding, BEFORE the read — captured now so a
  // completion can be detected against what we knew, not against whatever a
  // concurrent local write may have since changed it to. (Inlined rather than
  // `playbackSession.currentRow()` — that binding is defined later in the file.)
  const previousRowIndex = rowIndex(current.currentItemId)
  const previousRow = previousRowIndex < 0 ? null : queueRows()[previousRowIndex]
  const seqAtStart = localWriteSeq
  const generation = ++adoptionGeneration
  const providerAtStart = providerStore.getSnapshot()
  const isStale = () => [
    localWriteSeq !== seqAtStart,
    adoptionGeneration !== generation,
    providerStore.getSnapshot() !== providerAtStart,
    !current.isOwner && current.ownerPresent,
  ].some(Boolean)
  // The ONE uri this read cannot do without: the row this tab is anchored to. The
  // completion delete below and row continuity both compare against it, and a tab
  // that was a mirror until now (finding A3 makes it a reader) never warmed it —
  // the queue-wide prefetch no longer gates the read (A4). Normally cached: free.
  if (previousRow?.trackId)
    await warmAnchorUri(previousRow.trackId)
  // `seen` is the external watch handing over the read it just made, so a detected
  // change costs the one request that detected it.
  const live = seen ?? await readLivePlayback()

  // A newer AUTHORITATIVE local write landed while this read was in flight — e.g.
  // this very read was triggered by `MYBLOG_PLAYBACK_CHANGED` off our own command,
  // and the read lands inside Spotify's ack→apply window with the PREVIOUS state.
  // Discard rather than apply: the fresher local write is already correct, and an
  // adoption is a read, never the tie-breaker over an action. See `localWriteSeq`.
  if (isStale())
    return null

  // `unavailable` is a token/network failure, NOT "nothing is playing". Treating it
  // as silence would make a transient blip wipe a perfectly good current track —
  // the same distinction `readLivePlayback`'s own docstring insists on.
  if (live.state === 'unavailable')
    return live
  // An answer, whichever surface asked for it, ends any discovery retry.
  clearDiscoveryRetry()
  externalAnswered()
  if (current.discoveryFailed)
    patch({ discoveryFailed: false })

  // The row we thought was playing is no longer live — natural completion (or a
  // skip away from it that did not go through this session, e.g. another surface).
  // T2: "completion removes" the finished row. This is the ONE place that fires the
  // removal, replacing the never-called `onCompleted()` path — it is reached only
  // from a CONFIRMED read, never a timer reaching duration, which is exactly the bar
  // the RFC's own comment on `onCompleted` sets.
  //
  // BUG-26(b): a URI change is NOT the same claim as "the row finished". A
  // phone/native-client skip, or another surface changing the track mid-song, looks
  // identical to natural completion here — so before deleting, confirm the row's own
  // last-known position actually reached its end (within `BOUNDARY_BUFFER_MS`, the
  // same tolerance the boundary-check scheduler already uses for "close enough").
  // BUG-26(a): and if `previousRow` was itself only an ambiguous guess among
  // duplicate-track rows (`anchorAmbiguous`), it cannot be trusted to BE the row
  // that just finished at all — deleting it could destroy a never-played occurrence
  // while the one that actually played lingers, uncounted, in the queue.
  if (previousRow?.trackId) {
    const previousUri = cachedUri(previousRow.trackId)
    const liveUri = live.state !== 'idle' && live.trackId ? `spotify:track:${live.trackId}` : null
    if (previousUri && liveUri !== previousUri) {
      const fallbackDurationMs = previousRow.durationSec != null ? previousRow.durationSec * 1000 : null
      const previousDurationMs = current.durationMs ?? fallbackDurationMs
      const completed = previousDurationMs != null && positionNow() >= previousDurationMs - BOUNDARY_BUFFER_MS
      if (completed && !anchorAmbiguous) {
        const { bucket } = playbackQueue()
        if (bucket) {
          try {
            await deleteBucketItem(bucket.id, previousRow.itemId)
            bucketStore.setTree(withoutQueueItems(bucketStore.getTree(), bucket.id, [previousRow.itemId]))
          }
          catch {
            // Could not remove it — leave the row in place. The next adoption
            // (mount, or the next event) re-evaluates from scratch rather than
            // retrying here, so a transient delete failure never blocks playback.
          }
        }
      }
    }
  }

  // Queue cleanup can await storage; a newer read/action may win meanwhile.
  if (isStale())
    return null

  if (live.state === 'idle') {
    likedTrackId = null
    patch({
      playing: false,
      external: null,
      currentItemId: null,
      activeDeviceId: null,
      device: null,
      shuffle: null,
      repeat: null,
      volumePercent: null,
      liked: 'unknown',
    })
    anchorAmbiguous = false
    return live
  }

  // `paused` carries the full track payload and MUST be adopted, not folded into
  // idle: someone pausing on their phone should leave this panel showing that track
  // with a working ▶, which is the whole point of adopting external playback.
  // (`NowPlaying` folded paused into idle until 2026-08-03 and cleared its own card
  // in response to its own pause — the same trap.)
  // A read that got this far carries a device and a track, whatever else it says:
  // the recoverable half of the capability split is over (E1).
  deviceSeen()
  noteActiveDevice(live.deviceId ?? null)
  const device: PlaybackDevice | null = live.deviceId ?
{
    id: live.deviceId,
    name: live.deviceName ?? 'Spotify',
    type: current.devices?.find(item => item.id === live.deviceId)?.type ?? 'Unknown',
    isActive: true,
    isInPage: current.device?.id === live.deviceId && current.device.isInPage,
  } :
null
  const playing = live.state === 'playing'
  // Anchor on `readAtMs`, not `performance.now()`: Spotify stamps the position
  // somewhere inside the request window, and that field is the measured midpoint.
  // Using "whenever we got around to it" is what makes a progress line drift.
  const anchor: ClockAnchor | null = typeof live.progressMs === 'number' ?
    { ms: live.progressMs, wallMs: live.readAtMs } :
    null

  // Row lookup runs against the (possibly just-shrunk) live queue, so a completed
  // row can never be "found" again — the deletion above always lands first.
  // `current.currentItemId` is still `previousRow`'s id here (nothing has patched
  // it yet this call) — passing it as the anchor is what lets a live track that
  // hasn't actually changed stay resolved to the SAME occurrence instead of
  // re-guessing via first-match every read (BUG-26a).
  const { row, ambiguous } = rowForSpotifyTrack(live.trackId, current.currentItemId)
  if (row) {
    patch({
      currentItemId: row.itemId,
      external: null,
      playing,
      anchor,
      durationMs: live.durationMs,
      activeDeviceId: live.deviceId ?? null,
      device,
      shuffle: live.shuffle,
      repeat: live.repeat,
      volumePercent: live.volumePercent,
    })
    anchorAmbiguous = ambiguous
    loadLiked(live.trackId)
    scheduleBoundaryCheck()
    return live
  }
  anchorAmbiguous = false
  patch({
    currentItemId: null,
    external: {
      title: live.track,
      artist: live.artist,
      albumCoverUrl: live.albumCoverUrl,
      spotifyTrackId: live.trackId,
      spotifyAlbumId: live.albumSpotifyId,
      deviceName: live.deviceName,
    },
    playing,
    anchor,
    durationMs: live.durationMs,
    activeDeviceId: live.deviceId ?? null,
    device,
    shuffle: live.shuffle,
    repeat: live.repeat,
    volumePercent: live.volumePercent,
  })
  loadLiked(live.trackId)
  scheduleBoundaryCheck()
  return live
}

// ── replacing the queue ──────────────────────────────────────────────────────
// The owner's finding after using Step 6 (2026-08-03): "playing an album has no
// relationship to the queue", and "it has to work from a track too". Both were the
// same shape as the third finding the first half of this step already fixed —
// every ▶ in the product went straight to `play()` and never touched the session,
// so the queue described one thing while the speakers played another.
//
// The decision (owner, same day): **▶ REPLACES the queue and plays it.** Not
// append, not "play without touching the queue" — the thing you pressed becomes
// the queue. Which makes every play in the product pass through one place, so the
// panel is right by construction rather than by adoption.
//
// Replacing is destructive, so it comes with an Undo (the shipped bucket-local
// idiom — `AddToBucketMenu`'s toast + 되돌리기 — never a confirm dialog; this RFC
// closed OQ3 by choosing exactly that trade).

/** What a ▶ press means. A strict subset of `PlayIntent`, so it needs no conversion. */
export type ReplaceIntent =
	| { kind: 'album', albumId: string, title?: string } |
	{ kind: 'track', trackId: string, title?: string } |
  /** Picked songs, in the order given (the mini player's 선택 재생). */
	{ kind: 'tracks', trackIds: string[], title?: string }

/** What the caller's existing toast needs: one sentence, and an Undo when one applies. */
export interface ReplaceOutcome {
  ok: boolean
  message: string
  /** Non-null only when a non-empty queue was actually displaced. */
  undo: (() => Promise<UndoOutcome>) | null
  /** The ladder's own outcome, when a play was attempted — call sites already branch on it. */
  play: PlayOutcome | null
}

export interface UndoOutcome { ok: boolean, message: string }

const REPLACE_FAILED = '대기열을 바꾸지 못했어요'
const UNDO_FAILED = '이전 대기열을 되돌리지 못했어요'
/** Reused verbatim from the board's album-expansion path — one sentence per situation. */
const NO_TRACKS = '이 앨범은 아직 곡 정보가 없어요'

/**
 * The most track ids one replace may carry — the endpoint's own `track_ids` bound
 * (backend `PLAYBACK_QUEUE_REPLACE_MAX_TRACKS`, RFC OQ3). An Undo replays the
 * displaced queue as `track_ids`, so a displaced queue longer than this cannot be
 * restored in one call and no Undo is offered for it.
 */
const UNDO_MAX_TRACKS = 200

/** RFC §"When Undo is offered": only a displaced queue the endpoint can take back whole. */
function undoable(displacedTrackIds: string[]): boolean {
  return displacedTrackIds.length >= 1 && displacedTrackIds.length <= UNDO_MAX_TRACKS
}

/**
 * Make the queue hold `source` and nothing else — ONE request, ONE server
 * transaction (ARCH-playback-queue-atomic-replace).
 *
 * This replaced a client-side sequence (append, re-read, then one DELETE per
 * displaced row) whose every request could fail on its own. Under the account's
 * Lambda concurrency limit some did, and the undeleted rows reappeared at the
 * HEAD of the queue. The server now ends the queue fully replaced or untouched,
 * so the only state this function has to publish is the response.
 *
 * Empty `items` ⇒ nothing to queue (an album with no synced tracks); the server
 * left the queue untouched, so the tree is left untouched too.
 */
async function replaceQueue(
  bucketId: string,
  source: { albumId: string } | { trackIds: string[] },
): Promise<{ items: BoardAlbum[], displacedTrackIds: string[] }> {
  const result = await replacePlaybackQueue(bucketId, source)
  if (result.items.length > 0) {
    for (const r of result.items) {
      if (r.trackId)
        rememberSpotifyUri(r.trackId, r.spotifyUri)
    }
    bucketStore.setTree(withQueueReplaced(bucketStore.getTree(), bucketId, result.items))
  }
  return result
}

/**
 * Longer than `apiFetch`'s own 15 s timeout: a request the client gave up on can
 * still be running server-side, and only a read issued after it finishes sees it.
 */
export const REPLACE_REREAD_DELAY_MS = 20_000

/**
 * The narrow case the RFC names: the server committed, but the answer never
 * arrived. The client cannot tell that from a failure, so it re-reads instead of
 * keeping a screen that may show a queue the server already replaced.
 *
 * Twice. The first read catches a commit whose answer was dropped. It cannot catch
 * a request the client TIMED OUT on while the server was still working (a cold
 * Lambda, a waking database): that read can land before the commit, see the old
 * queue, and stamp it fresh for the store's whole SWR window. The second read,
 * after the server-side request must have ended, is the one that settles it.
 */
function rereadAfterFailedReplace(): void {
  void bucketStore.ensureFresh(true)
  window.setTimeout(() => void bucketStore.ensureFresh(true), REPLACE_REREAD_DELAY_MS)
}

function replacedMessage(intent: ReplaceIntent, count: number, degraded: boolean): string {
  const head = intent.kind === 'album' ?
    `대기열을 이 앨범 ${count}곡으로 바꿨어요` :
    intent.kind === 'tracks' ?
      `대기열을 고른 ${count}곡으로 바꿨어요` :
      '대기열을 이 곡으로 바꿨어요'
  // Rung 2's quality limit was said by the surfaces this replaces; keep saying it.
  const tail = degraded ? ` · ${IN_PAGE_MESSAGE}` : ''
  return `${head}${tail}`
}

/**
 * Put the displaced queue back.
 *
 * The same one-request replace pointed the other way: the displaced track ids, in
 * their old order. It deliberately does NOT restart the old audio. The harm
 * being undone is the lost queue; cutting off the album the member just started
 * would be a second surprise, not a reversal of the first. Instead the session
 * re-reads live playback, so the panel honestly reports the now-unqueued track as
 * playing outside the queue — the state the first half of this step shipped for.
 */
async function undoReplace(bucketId: string, trackIds: string[]): Promise<UndoOutcome> {
  try {
    const restored = await replaceQueue(bucketId, { trackIds })
    if (restored.items.length === 0)
      return { ok: false, message: UNDO_FAILED }
    // The restored rows are NEW memberships, so the id the session was holding
    // addresses a row that no longer exists. Clear it before asking what is live.
    authoritativePatch({ currentItemId: null })
    await syncFromLive()
    return { ok: true, message: '이전 대기열로 되돌렸어요' }
  }
  catch {
    rereadAfterFailedReplace()
    return { ok: false, message: UNDO_FAILED }
  }
}

async function resolveCapability(): Promise<void> {
  if (getActiveProvider() === 'youtube')
    return
  if (capabilityInflight)
    return capabilityInflight
  const account = captureAuthEpoch()
  const provider = providerStore.getSnapshot()
  capabilityInflight = (async () => {
    const r = await getStreamingToken()
    if (!isAuthEpochCurrent(account) || providerStore.getSnapshot() !== provider || getActiveProvider() === 'youtube')
      return
    if (r.ok) {
      patch({ capabilityTier: 'full', reconnect: false })
      writeReconnectFlag(false)
    }
    else {
      const reconnect = r.httpStatus === 502 || (r.status === 'disconnected' && readReconnectFlag())
      patch({ capabilityTier: 'fallback', reconnect })
      if (r.httpStatus === 502)
        writeReconnectFlag(true)
    }
  })().finally(() => {
    capabilityInflight = null
  })
  return capabilityInflight
}

function recordControlFailure(r: Exclude<PlayerCommandOutcome, { ok: true }>): void {
  if (r.reason === 'no-capability') {
    rememberSpotifyTransportProbe('no-capability')
    patch({ capabilityTier: 'fallback' })
  }
  else if (r.reason === 'no-active-device') {
    // NEITHER of the two lines above. `rememberSpotifyTransportProbe` writes the
    // session-storage standing that the settings matrix and the help page read as
    // "Spotify가 컨트롤을 거절했어요 — 보통 Premium이 아닐 때", and the tier degrade
    // is durable. A sleeping phone must not produce either claim.
    patch({ noActiveDevice: true })
  }
  else if (r.reason === 'token') {
    const reconnect = r.httpStatus === 502 ? true : current.reconnect
    patch({ capabilityTier: 'fallback', reconnect })
    if (r.httpStatus === 502)
      writeReconnectFlag(true)
  }
}

function loadLiked(trackId: string): void {
  if (getActiveProvider() === 'youtube')
    return
  if (likedTrackId === trackId)
    return
  likedTrackId = trackId
  patch({ liked: 'loading' })
  void getTrackLiked(trackId).then((r) => {
    if (likedTrackId !== trackId || getActiveProvider() === 'youtube')
      return
    if (r.ok) {
      patch({ liked: r.liked ? 'liked' : 'unliked' })
      rememberSpotifyLibraryProbe('available')
    }
    else if (r.reason === 'library-scope-missing') {
      patch({ liked: 'scope-missing' })
      rememberSpotifyLibraryProbe('scope-missing')
    }
    else {
      patch({ liked: 'unknown' })
    }
  })
}

/** `currentSpotifyTrackId()` as a URI, for comparing against a live read. */
function currentSpotifyUri(): string | null {
  const id = currentSpotifyTrackId()
  return id ? `spotify:track:${id}` : null
}

function currentSpotifyTrackId(): string | null {
  if (current.external)
    return current.external.spotifyTrackId
  const i = rowIndex(current.currentItemId)
  const row = i < 0 ? null : queueRows()[i]
  if (!row?.trackId)
    return null
  const uri = cachedUri(row.trackId)
  return uri?.startsWith('spotify:track:') ? uri.slice('spotify:track:'.length) : null
}

async function toggleLiked(): Promise<SetTrackLikedOutcome | null> {
  const trackId = currentSpotifyTrackId()
  if (!trackId || likedTrackId !== trackId || libraryBusy || (current.liked !== 'liked' && current.liked !== 'unliked'))
    return null
  const before = current.liked
  const nextLiked = before !== 'liked'
  libraryBusy = true
  patch({ liked: nextLiked ? 'liked' : 'unliked' })
  try {
    const r = await setTrackLiked(trackId, nextLiked)
    if (likedTrackId !== trackId)
      return r
    if (r.ok) {
      rememberSpotifyLibraryProbe('available')
    }
    else if (r.reason === 'library-scope-missing') {
      patch({ liked: 'scope-missing' })
      rememberSpotifyLibraryProbe('scope-missing')
    }
    else {
      // Optimistic rollback for token/network/provider failures.
      patch({ liked: before })
    }
    return r
  }
  finally {
    libraryBusy = false
  }
}

/** The volume the device last had, for a rollback: during a drag the screen is ahead of it. */
let deviceVolume: number | null = null

async function setMode(cmd: PlaybackModeCommand): Promise<PlaybackModeOutcome | null> {
  if (getActiveProvider() === 'youtube')
    return { ok: false, reason: 'no-capability' }
  // GATED (ARCH-playback-authority-convergence Step 1). Shuffle, repeat and volume
  // are playback mutations exactly as much as ⏯ is, and they were the one family
  // that never consulted ownership — so a mirror tab with a disabled transport
  // could still reach across and change them. A mirror forwards to the owner, same
  // as every other command; the owner acts locally.
  if (!current.isOwner && !await gate({ kind: 'mode', cmd }))
    return null
  // COALESCED (Step 3, E3). This used to be `if (modeBusy) return null`, which
  // threw away every value a volume drag produced while one request was in
  // flight — the last one included, so the speaker settled on whichever value
  // happened to win the race rather than on where the member left the slider.
  if (cmd.kind === 'volume') {
    if (intentInFlight.has('mode:volume')) // remembered, not sent yet: the thumb must stay under the pointer
      authoritativePatch({ volumePercent: cmd.percent })
    else
      deviceVolume = current.volumePercent
  }
  return coalesced(`mode:${cmd.kind}` as const, () => runMode(cmd))
}

/** The pre-write value of the ONE field `cmd` owns — never its siblings'. */
function rollbackFor(
  cmd: PlaybackModeCommand,
  before: { shuffle: boolean | null, repeat: RepeatMode | null, volumePercent: number | null },
): Partial<PlaybackSessionState> {
  if (cmd.kind === 'shuffle')
    return { shuffle: before.shuffle }
  if (cmd.kind === 'repeat')
    return { repeat: before.repeat }
  return { volumePercent: before.volumePercent }
}

async function runMode(cmd: PlaybackModeCommand): Promise<PlaybackModeOutcome> {
  const before = {
    shuffle: current.shuffle,
    repeat: current.repeat,
    volumePercent: cmd.kind === 'volume' ? deviceVolume : current.volumePercent,
  }
  let optimisticPatch: Partial<PlaybackSessionState>
  if (cmd.kind === 'shuffle')
    optimisticPatch = { shuffle: cmd.on }
  else if (cmd.kind === 'repeat')
    optimisticPatch = { repeat: cmd.mode }
  else
    optimisticPatch = { volumePercent: cmd.percent }
  authoritativePatch(optimisticPatch)
  const r = await sendPlaybackMode(cmd)
  if (r.ok) {
    if (cmd.kind === 'volume')
      deviceVolume = cmd.percent
    deviceSeen()
    return r
  }
  if (r.reason === 'unsupported-on-device') {
    // Roll back to the exact pre-write value; null is only one possible device value.
    authoritativePatch({ volumePercent: before.volumePercent })
  }
  else if (r.reason === 'no-capability') {
    // Refused, so the device still has the old value.
    authoritativePatch(rollbackFor(cmd, before))
    rememberSpotifyTransportProbe('no-capability')
    patch({ capabilityTier: 'fallback' })
  }
  else if (r.reason === 'no-active-device') {
    // Recoverable — roll the optimistic write back, and record the recoverable
    // state WITHOUT degrading the tier (E1).
    //
    // Only THIS command's field, which review caught: a blanket `{...before}`
    // was safe while one `modeBusy` serialized every mode, and is not now that
    // the three are separate coalescer keys and genuinely overlap. A volume 404
    // would have reverted a shuffle that had already succeeded.
    authoritativePatch(rollbackFor(cmd, before))
    patch({ noActiveDevice: true, notice: noticeForCommand({ ok: false, reason: 'no-active-device' }) })
  }
  else {
    // Back to the last known value first: after a drag two failures can share one
    // read, which the second makes stale, and nothing else would correct the thumb.
    authoritativePatch(rollbackFor(cmd, before))
    // The old card reconciled transient/token failures with its ordinary one-shot.
    void syncFromLive()
  }
  return r
}

async function refreshDevices() {
  // Forward, but do NOT return: the local list still populates this tab's own
  // picker. Only `deviceSeen()` is owner-only (see its guard).
  if (!current.isOwner && current.ownerPresent)
    playbackOwnership.post({ type: 'command', cmd: { kind: 'refresh-devices' } })
  patch({ devices: null })
  const r = await listDevices()
  if (r.ok) {
    patch({
      devices: r.devices,
      activeDeviceId: r.devices.find(device => device.isActive)?.id ?? null,
    })
    // The device the last command could not find has appeared. This is the
    // recovery the split exists for: the member opens Spotify, the picker lists
    // it, and the transport comes back without a reload (E1).
    if (r.devices.length > 0)
      deviceSeen()
  }
  return r
}

export type DeviceTransferResult =
	TransferOutcome |
	/** Handed to the owning tab, which moves the sound (or says it could not). */
	{ ok: false, reason: 'forwarded' }

async function transferTo(deviceId: string, opts?: { raiseInPageFirst?: boolean, keepPaused?: boolean }): Promise<DeviceTransferResult> {
  // GATED (ARCH-playback-authority-convergence Step 1), and the two halves are
  // gated DIFFERENTLY on purpose.
  //
  // "이 브라우저" raises an in-page SDK device in whichever tab runs it. Forwarding
  // that to the owner would raise the WRONG tab, and running it ungated in a mirror
  // produced the exact state ownership exists to forbid: two SDK devices, with the
  // lease on neither of the ones the member is looking at. It is also the most
  // explicit "make sound HERE" there is — the same reasoning `replaceQueueAndPlay`
  // uses — so it takes the lease outright rather than asking.
  //
  // A transfer to a real Connect device moves audio out of every tab, so it is an
  // ordinary forwardable command.
  if (opts?.raiseInPageFirst) {
    if (!await playbackOwnership.ensureOwner())
      return { ok: false, reason: 'transient' }
  }
  else if (!current.isOwner) {
    // `gate` also answers false when nobody owned playback and the claim failed.
    const forwarded = current.ownerPresent
    if (!await gate({ kind: 'transfer', deviceId, keepPaused: opts?.keepPaused }))
      return { ok: false, reason: forwarded ? 'forwarded' : 'transient' }
  }
  const r = await transferPlayback(deviceId, opts)
  if (!r.ok)
    return r
  if (!opts?.raiseInPageFirst) {
    patch({
      activeDeviceId: deviceId,
      devices: current.devices?.map(device => ({ ...device, isActive: device.id === deviceId })) ?? null,
    })
  }
  else {
    // The SDK chooses the cold-start in-page id internally, so re-list once to
    // learn its real id instead of storing a synthetic value as activeDeviceId.
    await refreshDevices()
  }
  return r
}

/**
 * Move the shared playhead and make the session anchor authoritative immediately.
 *
 * The provider write has no response body, so an actively-playing seek performs
 * one confirmation read after the optimistic re-anchor. A paused seek is already
 * exact and does not pay for that read. `authoritativePatch` bumps `localWriteSeq`
 * before confirmation starts, so an older event-driven read cannot overwrite the
 * target; a newer local write likewise makes the confirmation discard itself.
 */
async function seekTo(ms: number, onReanchored?: () => void): Promise<PlayerCommandOutcome | null> {
  const target = Math.max(0, Math.round(ms))
  if (!current.currentItemId && !current.external)
    return null
  if (!current.isOwner && !await gate({ kind: 'seek', positionMs: target }))
    return null
  // COALESCED (Step 3, E2) — the old `if (current.busy) return null` discarded a
  // scrub issued while the previous one was still in flight, and a scrub is
  // exactly the gesture that produces those.
  //
  // But `busy` (now: a play that CANNOT coalesce) is still a refusal, and review
  // caught me dropping it wholesale. `runSeek`'s claim that "every surface renders
  // the seek bar disabled while it is true" holds for `GlobalPlaybackBar` and NOT
  // for a lyric line tap, which never had its own busy check because THIS was it.
  // A line tap could therefore seek into a `playAt`/`replaceQueueAndPlay` still in
  // flight, against a track that is about to be replaced.
  if (current.busy)
    return null
  return coalesced('seek', () => runSeek(target, onReanchored))
}

async function runSeek(target: number, onReanchored?: () => void): Promise<PlayerCommandOutcome> {
  // `busy` is NOT set here any more (Step 3). It means "an operation that cannot
  // coalesce is in flight", and every surface renders the transport and the seek
  // bar disabled while it is true — which, for a command that now coalesces, would
  // block the very second press the coalescer exists to accept. A seek DRAG issues
  // a command per pointermove, so this was the difference between the last value
  // landing and the drag ending wherever the first request happened to finish.
  const result = await sendPlayerCommand({ kind: 'seek', positionMs: target })
  if (!result.ok) {
    recordControlFailure(result)
    authoritativePatch({ notice: noticeForCommand(result) })
    if (isRestricted(result))
      void syncFromLive()
    return result
  }

  rememberSpotifyTransportProbe('available')
  deviceSeen()
  authoritativePatch({
    anchor: { ms: target, wallMs: performance.now() },
    notice: current.degraded ? { tone: 'degraded', message: IN_PAGE_MESSAGE } : null,
  })
  const seekWriteSeq = localWriteSeq
  onReanchored?.()
  scheduleBoundaryCheck()
  if (current.playing) {
    // `sendPlayerCommand` dispatches MYBLOG_PLAYBACK_CHANGED synchronously before
    // resolving. That listener's adoption therefore started before the
    // authoritative anchor above and may still own readLivePlayback's single-flight
    // promise. Drain it first: treating it as the confirmation would let a
    // pre-write provider snapshot overwrite the optimistic target.
    const preWriteAdoption = playbackChangeAdoption
    if (preWriteAdoption)
      await preWriteAdoption
    // A newer local action won while the echo drained. Its state is authoritative;
    // do not launch a seek confirmation that belongs to the superseded write.
    if (current.playing && localWriteSeq === seekWriteSeq)
      await syncFromLive()
  }
  return result
}

/**
 * Adopt the live answer as soon as it lands, then let the queue match catch up.
 *
 * OPS-project-stabilization Step 2A (finding A4). This used to hand
 * `Promise.all([prefetchUris(…), resolveCapability()])` to `adoptLive()` as a
 * gate, so the current song could not appear until every queue row's URI had
 * resolved — work the song's own display never needed. The prefetch still runs,
 * alongside the read instead of in front of it, and when it lands a song first
 * shown as external is re-matched to its queue row with no second read.
 */
async function adoptWithPrefetch(seen?: LivePlayback): Promise<LivePlayback | null> {
  const prefetched = Promise.all([warmQueueUris(), resolveCapability()])
  const anchorBefore = current.currentItemId
  const live = await adoptLive(seen)
  if (live && (live.state === 'playing' || live.state === 'paused') && current.external?.spotifyTrackId === live.trackId) {
    // Detached: the caller — and anyone deduped onto this sync — has its answer
    // now, and must not be held for the queue's URIs (finding A4).
    const { trackId } = live
    const generation = adoptionGeneration
    const seq = localWriteSeq
    void prefetched.then(() => rematchExternal(trackId, anchorBefore, generation, seq))
  }
  return live
}

/**
 * `rowForSpotifyTrack` is cache-only by design, so a queue track read before its
 * URI was warm comes back external. Fix the label once the cache is warm — but only
 * while nothing newer (an adoption, a local write) has spoken since.
 */
function rematchExternal(trackId: string, anchorItemId: string | null, generation: number, seq: number): void {
  if (adoptionGeneration !== generation || localWriteSeq !== seq || current.currentItemId != null || current.external?.spotifyTrackId !== trackId)
    return
  // The pre-read anchor keeps a duplicate-track queue on the same occurrence (BUG-26a).
  const { row, ambiguous } = rowForSpotifyTrack(trackId, anchorItemId)
  if (!row)
    return
  patch({ currentItemId: row.itemId, external: null })
  anchorAmbiguous = ambiguous
  scheduleBoundaryCheck()
}

/** Adopt whatever is actually sounding. */
function syncFromLive(): Promise<void> {
  return runLiveSync(0)
}

function runLiveSync(attempt: number): Promise<void> {
  if (getActiveProvider() === 'youtube') {
    adoptYouTube()
    return Promise.resolve()
  }
  if (!isReader()) {
    playbackOwnership.post({ type: 'sync-request' })
    return Promise.resolve()
  }
  if (liveSync)
    return liveSync
  const request = adoptWithPrefetch().then(live => afterDiscoveryRead(live, attempt)).finally(() => {
    if (liveSync === request)
      liveSync = null
  })
  liveSync = request
  return request
}

/**
 * OPS-project-stabilization Step 2A — what a surface that must SEE the live answer
 * got back from reading it through the session.
 *
 *   · `adopted`    — the read happened and the session applied it (or found it
 *                    `unavailable` and kept what it had); `live` is the answer.
 *   · `superseded` — the session is itself settling playback right now (a command,
 *                    a jump, a boundary burst), or a newer write, adoption or
 *                    provider change won while the read was in flight. The session
 *                    will hold the fresher truth; the caller takes it from there.
 *   · `mirror`     — another tab owns playback, so this tab may not adopt. The
 *                    caller reads for itself.
 */
export type LiveObservation = { k: 'adopted', live: LivePlayback } | { k: 'superseded' } | { k: 'mirror' }

/**
 * OPS-project-stabilization Step 2A (finding B) — the lyrics viewer's own read, taken
 * THROUGH the session instead of beside it.
 *
 * The viewer used to call `readLivePlayback()` directly. That read could see song B
 * while the session still named A, and the viewer's adoption rule ("session-confirmed
 * identity beats a viewer-local guess") then put it straight back on A: A → B → A.
 * Going through `adoptLive()` makes the fresh observation the session's too, under the
 * fences every other adoption already has, so there is one current song and the
 * Global Player moves with the viewer. In the owner tab it is the caller's ONE read,
 * not an extra one.
 *
 * It does NOT read while the session is settling playback itself. A command's own
 * confirmation burst is still waiting out Spotify's ack→apply window; a read started
 * inside it would adopt the song the command just left, flicker every surface back,
 * and — by bumping the adoption generation — discard the burst's own in-flight read.
 *
 * A mirror is told so and asks nobody: it may not adopt, and a sync request per read
 * would buy one owner read per viewer read. The viewer asks the owner only when its
 * own answer disagrees with the session (`syncFromLive()` forwards it).
 */
async function observeLive(): Promise<LiveObservation> {
  if (getActiveProvider() !== 'youtube' && !current.isOwner && current.ownerPresent)
    return { k: 'mirror' }
  if (current.busy || current.transportBusy || completionBurstRunning())
    return { k: 'superseded' }
  const live = await adoptWithPrefetch()
  return live ? { k: 'adopted', live } : { k: 'superseded' }
}

/**
 * The Spotify track id the session currently believes is sounding, whatever the
 * anchor happens to be — external reads carry one directly, a queue-matched row
 * goes through the cache-only reverse lookup.
 */
function liveUriOf(live: LivePlayback | null): string | null {
  if (!live || live.state === 'idle' || live.state === 'unavailable' || !live.trackId)
    return null
  return `spotify:track:${live.trackId}`
}

export type QueueJumpResult =
	| { ok: true } |
	/** Handed to the owning tab; this tab does nothing more. */
	{ ok: false, reason: 'forwarded' } |
	{ ok: false, reason: 'nothing-to-send' | 'no-capability' | 'token' | 'transient' } |
	/**
	 * The command was accepted and Spotify never reported the target track. The
	 * session has ALREADY reconciled itself to whatever is really playing; this
	 * reason exists so the surface that asked can say so rather than sit on an
	 * optimistic guess.
	 */
	{ ok: false, reason: 'unconfirmed' }

const JUMP_CONFIRM_TRIES = 4
const JUMP_CONFIRM_GAP_MS = 500

/**
 * Tap a row of Spotify's own queue.
 *
 * This lived inside `LyricsViewer` until ARCH-playback-authority-convergence Step 1,
 * which is why the viewer needed `awaitingTrack`, `confirmJump` and an optimistic
 * `trackId` of its own — and why the failure mode was permanent. `confirmJump`
 * DISCARDED `confirmTransport`'s boolean, so exhausting the budget left the viewer
 * showing B while Spotify played A, with nothing left to correct it.
 *
 * Here, every confirmation attempt is an `adoptLive()`, so the session is
 * continuously reconciled to the truth whether or not the jump lands. Giving up is
 * therefore not a divergence any more — it is a session that already believes the
 * right thing, plus a caller that gets told the tap did not take.
 */
async function jumpToSpotifyQueue(items: QueueEntry[], index: number, context: JumpContext | null): Promise<QueueJumpResult> {
  const target = items[index]
  if (!target?.uri)
    return { ok: false, reason: 'nothing-to-send' }
  if (!current.isOwner && !await gate({ kind: 'queue-jump', items, index, context }))
    return { ok: false, reason: 'forwarded' }

  if (getActiveProvider() === 'youtube')
    closeYouTubePlayer()
  patch({ busy: true })
  const r: JumpOutcome = await jumpToQueueIndex(items, index, context)
  if (!r.ok) {
    const reason = r.reason === 'nothing-to-send' ? 'nothing-to-send' : r.reason
    authoritativePatch({
      busy: false,
      notice: reason === 'nothing-to-send' ?
        null :
        noticeForCommand({ ok: false, reason } as Exclude<PlayerCommandOutcome, { ok: true }>),
    })
    return { ok: false, reason }
  }

  // Optimistic, and authoritative for the same reason `togglePlay` is: the command
  // we just issued is the most direct evidence there is, and `MYBLOG_PLAYBACK_CHANGED`
  // has already fired into Spotify's ack→apply window.
  //
  // `rung`/`degraded` come from the ladder that just ran, exactly as in `playFrom`.
  // Dropping them (the shape this had when the jump lived in `LyricsViewer`) meant a
  // cold-start jump — rung 1 answers `NO_ACTIVE_DEVICE`, rung 2 raises this tab as
  // the SDK device — left `rung: null` on the shared state: no 음질 제한 notice, and
  // every mirror tab reading `ownerRung: null` decided it could still control
  // playback. That is the ownership gate this step exists to close, half-open.
  authoritativePatch({
    busy: false,
    playing: true,
    rung: r.rung,
    degraded: r.degraded,
    notice: r.degraded ? { tone: 'degraded', message: IN_PAGE_MESSAGE } : null,
  })
  const wanted = `spotify:track:${target.id}`
  let last: LivePlayback | null = null
  const settled = await confirmTransport(
    async () => {
      last = await adoptLive()
    },
    () => liveUriOf(last) === wanted,
    { tries: JUMP_CONFIRM_TRIES, gapMs: JUMP_CONFIRM_GAP_MS },
  )
  if (settled)
    return { ok: true }
  // The budget is spent. The reads above have already written whatever is really
  // playing, so nothing is left dangling — say it plainly and stop.
  patch({ notice: { tone: 'error', message: '그 곡으로 넘어가지 못했어요. 잠시 후 다시 시도해 주세요', reason: 'transient' } })
  return { ok: false, reason: 'unconfirmed' }
}

function isRestricted(r: PlayerCommandOutcome): boolean {
  return !r.ok && r.reason === 'transient' && r.restricted === true
}

/**
 * Pause or resume. A restriction usually means Spotify is already there — paused on
 * the phone a moment ago — so read once, and call it done when that is the case.
 */
async function sendPlaying(playing: boolean): Promise<PlayerCommandOutcome> {
  const r = await sendPlayerCommand({ kind: playing ? 'play' : 'pause' })
  if (isRestricted(r)) {
    await syncFromLive()
    if (current.playing === playing)
      return { ok: true }
  }
  return r
}

async function runTogglePlay(): Promise<void> {
  // Anything we can SEE, we can control. Gating this on `currentItemId` was the
  // shipped bug: a track playing from an album page or a phone showed up nowhere
  // and could not be paused from here. External playback is a first-class subject
  // of the transport, not a read-only curiosity.
  if (!current.currentItemId && !current.external)
    return
  if (startingPlay())
    return
  if (!current.isOwner && !await gate({ kind: 'toggle-play' }))
    return
  // ARCH-playback-authority-convergence Step 2. A future-tail mutation made while
  // paused was DEFERRED, not dropped — reissuing then would have started audio the
  // member did not ask for. Resuming is when that debt comes due, and paying it
  // with the reissue IS the resume: `play({uris:[current, …tail]})` starts sound
  // and `seekTo` puts the playhead back, so the first thing heard after ▶ already
  // follows the order on screen. A plain resume here would play the stale order.
  if (!current.playing && queueDirty && current.isOwner && rowIndex(current.currentItemId) >= 0) {
    if (await reissueFromCurrent('transport'))
      return
    // The reissue could not be delivered and has said so. Fall through to the
    // ordinary resume: refusing to start playback because an ORDER could not be
    // applied would be a worse failure than the stale order it is protecting.
  }
  // No `busy` here either — see `runSeek`. ⏯⏯ is the same double-press ⏭⏭ is.
  const nowPlaying = !current.playing
  const r = await sendPlaying(nowPlaying)
  if (!r.ok) {
    recordControlFailure(r)
    authoritativePatch({ notice: noticeForCommand(r) })
    return
  }
  deviceSeen()
  if (getActiveProvider() === 'spotify')
    rememberSpotifyTransportProbe('available')
  // AUTHORITATIVE — this is exactly the RFC's own recorded bug ("start playback
  // and the panel shows ▶, pause and it snaps back to Ⅱ"): `sendPlayerCommand`
  // already dispatched `MYBLOG_PLAYBACK_CHANGED` before returning here, which may
  // already be mid-flight on a stale `adoptLive()` read. Bumping the seq now is
  // what makes that read discard itself instead of overwriting this.
  authoritativePatch({
    playing: nowPlaying,
    // Freeze the clock where it stands on pause; re-anchor from there on resume.
    // Same trick NowPlaying uses — no extra read just to learn a position we know.
    anchor: current.anchor ? { ms: positionNow(), wallMs: performance.now() } : null,
    // Rung 2's quality limit is a session fact, not a one-action toast. Keep its
    // shipped sentence through successful transport changes until a full-quality
    // play replaces the session.
    notice: current.degraded ? { tone: 'degraded', message: IN_PAGE_MESSAGE } : null,
  })
  if (nowPlaying)
    scheduleBoundaryCheck()
  else
    clearBoundaryCheck()
}

/**
 * A ▶ is between its press and its first note. Transport aims at the device's
 * CURRENT track, which is the old one: a ⏯ would pause what the ▶ is about to
 * replace and make its read-back see "not playing", a ⏭ would start a second play
 * racing the first. Both ended with playback moved into the browser. Checked on the
 * owner, so a mirror's forwarded press is refused the same way.
 */
function startingPlay(): boolean {
  return current.pendingItemId !== null || current.pendingLabel !== null
}

/**
 * When ⏭/⏮ reads back where the new song is, after the play was accepted. Late enough
 * for a slow device to have started; the one read is all it gets.
 */
export const SKIP_CONFIRM_MS = 1_500

/**
 * ⏭/⏮ inside the queue. They skip the ladder's read-back (the device was just playing),
 * so the position starts as a guess of 0; one read, 1:1 with the press, measures it.
 */
async function skipTo(index: number): Promise<void> {
  const sentMs = performance.now()
  const r = await playFrom(index, { confirmRemote: false }, false)
  if (r?.ok)
    void confirmSkipPosition(sentMs)
}

async function confirmSkipPosition(sentMs: number): Promise<void> {
  const { anchor } = current
  const trackId = currentSpotifyTrackId()
  if (!trackId)
    return
  await new Promise(resolve => setTimeout(resolve, SKIP_CONFIRM_MS))
  // Any newer press, seek, pause or adoption has replaced the guess already.
  if (current.anchor !== anchor)
    return
  const live = await readLivePlayback()
  // An answer that still names the song just left — or this one from before the skip,
  // further along than the time since — must not be adopted: it would put the old row
  // back as current, near its end, where the next change deletes it as finished.
  if (current.anchor !== anchor || live.state !== 'playing' || live.trackId !== trackId || (live.progressMs ?? 0) > live.readAtMs - sentMs)
    return
  await adoptLive(live)
}

async function runNext(): Promise<void> {
  if (getActiveProvider() === 'youtube')
    return
  if (startingPlay())
    return
  if (!current.currentItemId && current.external)
    return externalAdvance('next')
  if (current.isOwner || await gate({ kind: 'next' }))
    await advance('skip')
}

async function runPrevious(): Promise<void> {
  if (getActiveProvider() === 'youtube')
    return
  if (startingPlay())
    return
  if (!current.currentItemId && current.external)
    return externalAdvance('previous')
  const i = rowIndex(current.currentItemId)
  if (i < 0 || !(current.isOwner || await gate({ kind: 'previous' })))
    return
  if (i > 0)
    await skipTo(i - 1)
  else // Nothing before the first row: back to the start of its song.
    await seekTo(0)
}

export const playbackSession = {
  subscribe(cb: () => void): () => void {
    listeners.add(cb)
    return () => listeners.delete(cb)
  },
  getSnapshot(): PlaybackSessionState {
    return current
  },
  /** SSR — both forms are client-only, so this only guards hydration. */
  getServerSnapshot(): PlaybackSessionState {
    return EMPTY
  },

  /** The row the session believes is sounding, or null. Resolved against the LIVE tree. */
  currentRow(): BoardAlbum | null {
    const i = rowIndex(current.currentItemId)
    return i < 0 ? null : queueRows()[i]
  },

  /**
   * Spotify track id for whatever the session believes is sounding, or null.
   * `external` already carries one; a queue-matched row only has the DB id, so
   * it goes through the same cache-only reverse lookup `rowForSpotifyTrack`
   * uses in the other direction — never triggers a resolve, so a cold cache is
   * a null here rather than a request (ARCH-entity-interaction-domain-audit
   * Step 3c: this is how a consumer, e.g. the lyrics viewer, confirms the
   * session's anchor is actually for the track it has open before trusting it).
   */
  currentSpotifyTrackId(): string | null {
    return currentSpotifyTrackId()
  },

  /**
   * A drop landed. T2's whole drop rule lives here:
   *   · nothing current  → the first dropped track starts immediately;
   *   · playing OR PAUSED, queue-anchored OR external → append only, never seize.
   *
   * "Never seize" is narrower than it used to read. Since ARCH-playback-authority-
   * convergence Step 2 an append IS a future-tail mutation, and OQ1's answer is
   * that those apply live — so a drop while playing costs the reissue's brief
   * restart of the sounding track, and a drop while paused is deferred to the next
   * resume. What this rule still guarantees is what it was written for: the drop
   * does not take playback away from what the member chose, and it never starts
   * audio that was not already running.
   *
   * Paused counts as busy on purpose — resuming someone's paused queue because they
   * dropped a track is the interruption the rule exists to prevent.
   *
   * BUG-29: `currentItemId` alone is null for BOTH "nothing playing" and "something
   * IS playing, just not from our queue" (`external`) — the same distinction
   * `togglePlay()`/`externalAdvance()` already treat as first-class. A drop landing
   * during genuinely external playback must append, not interrupt it.
   *
   * The write has ALREADY happened when this is called (write first, play after), so
   * a play failure here cannot roll the write back — and must not try to.
   */
  async onDropped(): Promise<void> {
    if (current.currentItemId !== null || current.external !== null)
      return // playing or paused, queue-anchored or external → append only
    const rows = queueRows()
    if (rows.length === 0)
      return
    await playbackSession.playAt(rows[0].itemId)
  },

  /** Play from a specific row (a tap on the queue). Re-issues our own tail from there. */
  async playAt(itemId: string): Promise<void> {
    const i = queueRows().findIndex(r => r.itemId === itemId)
    if (i >= 0 && (current.isOwner || await gate({ kind: 'play-at', itemId })))
      await playFrom(i)
  },

  /**
   * A ▶ on Spotify URIs that are not catalog entities (the card's 이어듣기), so the
   * queue is left alone. It takes the lease first, like every explicit ▶, which
   * also stops a video playing in another tab.
   */
  async playUris(uris: string[]): Promise<PlayOutcome> {
    await playbackOwnership.ensureOwner()
    const wasVideo = getActiveProvider() === 'youtube'
    const r = await play({ kind: 'uris', uris })
    if (r.ok) {
      // A plain patch: the play's own event read names the song and must land.
      patch({ rung: r.rung, degraded: r.degraded, notice: r.degraded ? { tone: 'degraded', message: IN_PAGE_MESSAGE } : null })
    }
    else if (wasVideo) {
      // The video was closed to make room, so none of it is left to show.
      clearNowPlaying()
    }
    return r
  },

  /**
   * A ▶ was pressed on an album or a track: that becomes the queue, and it plays.
   *
   * The single entry every ▶ in the product routes through, which is the point —
   * before this, three surfaces called `play()` directly and the queue had no idea.
   *
   * Ordering, and why it is this way:
   *   1. read the tree (the surfaces owning a ▶ may never have loaded it, and the
   *      Playback Bucket is minted lazily on that first read);
   *   2. replace the queue in ONE request (`PUT …/playback-queue`): the server
   *      swaps every row in one transaction and answers with the new rows, each
   *      already carrying its Spotify URI (ARCH-playback-queue-atomic-replace);
   *   3. **play from the new head** — the tail's URIs come from those rows, so this
   *      step sends no resolve at all;
   *   4. hand back an Undo when the displaced queue is one the endpoint can take
   *      back whole (1..200 tracks).
   */
  async replaceQueueAndPlay(intent: ReplaceIntent): Promise<ReplaceOutcome> {
    // BUG-23: this press waits for any still-in-flight press ahead of it — see
    // `replaceChain`. Queued here, before the lease/tree work below, so a second
    // press never starts while an earlier press's replace-and-play is still open.
    const run = async (): Promise<ReplaceOutcome> => {
      // ▶ is the most explicit "make sound HERE" there is, and this path can reach
      // rung 2, which raises *this* tab as the SDK device. So it takes the lease
      // rather than forwarding: T4 makes an explicit claim unconditional precisely
      // so a deliberate press is never argued with. Forwarding instead would also
      // strand the Undo — the toast belongs to the tab that pressed, and its rows
      // were replaced by this tab's own request.
      await playbackOwnership.ensureOwner()
      patch({ busy: true, notice: null, pendingLabel: intent.title ?? '' })
      try {
        if (intent.kind === 'track') {
          const mapped = await tryPlayYouTubeTrack(intent)
          if (mapped) {
            clearBoundaryCheck()
            clearReissue()
            issuedTail = null
            queueDirty = false
            authoritativePatch({ busy: false, notice: mapped.ok ? null : noticeForFailure(mapped) })
            if (mapped.ok) {
              adoptYouTube()
              void prefetchUris([intent.trackId])
            }
            return { ok: mapped.ok, message: mapped.message, undo: null, play: mapped }
          }
        }
        await bucketStore.ensureFresh()
        const { bucket } = playbackQueue()
        if (!bucket) {
          // No Playback Bucket ⇒ no queue to replace (the account is not playback
          // eligible). Still play: they asked for sound, and refusing here would be a
          // regression against the behaviour these call sites shipped with.
          const r = await play(intent.kind === 'tracks' ?
            { kind: 'uris', uris: (await Promise.all(intent.trackIds.map(id => resolveUri(id)))).filter((u): u is string => !!u) } :
            intent)
          authoritativePatch({ busy: false, notice: r.ok ? null : noticeForFailure(r) })
          return { ok: r.ok, message: r.message, undo: null, play: r }
        }

        const source = intent.kind === 'album' ?
          { albumId: intent.albumId } :
          { trackIds: intent.kind === 'tracks' ? intent.trackIds : [intent.trackId] }
        let replaced: Awaited<ReturnType<typeof replaceQueue>>
        try {
          replaced = await replaceQueue(bucket.id, source)
        }
        catch {
          // The server's transaction either committed or did not; it never leaves a
          // mix. Re-read so the screen shows whichever it was, and say it failed.
          rereadAfterFailedReplace()
          authoritativePatch({ busy: false, notice: { tone: 'error', message: REPLACE_FAILED } })
          return { ok: false, message: REPLACE_FAILED, undo: null, play: null }
        }
        if (replaced.items.length === 0) {
          // Nothing to queue, so the server left the queue untouched.
          const message = intent.kind === 'album' ? NO_TRACKS : REPLACE_FAILED
          authoritativePatch({ busy: false, notice: { tone: 'error', message } })
          return { ok: false, message, undo: null, play: null }
        }

        const outcome = await playFrom(0)
        const { displacedTrackIds } = replaced
        const undo = undoable(displacedTrackIds) ?
          () => enqueueReplace(() => undoReplace(bucket.id, displacedTrackIds)) :
          null

        if (!outcome || !outcome.ok) {
          // The queue WAS replaced — that write succeeded and stands. Only the play
          // failed, so its own sentence is what the member needs, and the Undo is
          // still offered because their old queue is still gone.
          return { ok: false, message: outcome?.message ?? REPLACE_FAILED, undo, play: outcome }
        }
        return {
          ok: true,
          message: replacedMessage(intent, replaced.items.length, outcome.degraded),
          undo,
          play: outcome,
        }
      }
      catch {
        // The tree read or the ladder threw. The replace itself has its own catch
        // above, so a throw here never follows a half-applied queue.
        authoritativePatch({ busy: false, notice: { tone: 'error', message: REPLACE_FAILED } })
        return { ok: false, message: REPLACE_FAILED, undo: null, play: null }
      }
      finally {
        // `playFrom` takes over with `pendingItemId`; every other way out ends here.
        if (current.pendingLabel !== null)
          patch({ pendingLabel: null })
      }
    }
    return enqueueReplace(run)
  },

  /**
   * COALESCED under the shared `'transport'` key (Step 3, E2), along with
   * next/previous: they are three presses on one row of buttons and a member
   * mashing them expects each press to land, not to be swallowed because the
   * previous one is still in the air.
   */
  async togglePlay(): Promise<void> {
    await coalesced('transport', () => runTogglePlay())
  },

  /** Skip forward. Completion and an explicit skip are the same transition for the queue. */
  async next(): Promise<void> {
    await coalesced('transport', () => runNext())
  },

  async previous(): Promise<void> {
    await coalesced('transport', () => runPrevious())
  },

  /**
   * The track finished. T2: its row is DELETED and the next becomes current.
   *
   * Only ever called from a CONFIRMED track change — never from a timer reaching
   * duration. Auto-removal is destructive (the RFC names it as a risk), and a bad
   * "finished" signal would delete a row the user still wanted.
   */
  async onCompleted(): Promise<void> {
    await advance('completed')
  },

  /**
   * A row was removed by the user. If it was the current one, advance to what took
   * its place (and keep playing if we were playing) — T2's "removing the current
   * item advances".
   */
  async onRemoved(itemId: string): Promise<void> {
    if (itemId !== current.currentItemId)
      return
    const wasPlaying = current.playing
    const rows = queueRows()
    const i = rows.findIndex(r => r.itemId === itemId)
    const { bucket } = playbackQueue()
    const spotifyTrackId = currentSpotifyTrackId()
    // The DELETE endpoint does not mutate bucketStore. Remove the confirmed
    // membership here, while its old index is still knowable, so that index now
    // addresses the successor rather than replaying the deleted row.
    if (bucket && i >= 0)
      bucketStore.setTree(withoutQueueItems(bucketStore.getTree(), bucket.id, [itemId]))
    const after = queueRows()
    const nextIdx = i >= 0 ? i : 0
    if (nextIdx < after.length && wasPlaying) {
      await playbackSession.playAt(after[nextIdx].itemId)
      return
    }
    if (wasPlaying) {
      if (!current.isOwner && !await gate({ kind: 'toggle-play' }))
        return
      // Still sounding, no longer a row of ours: keep it on the bar until the pause lands.
      const row = rows[i]
      authoritativePatch({
        currentItemId: null,
        external: {
          title: row?.title ?? null,
          artist: row?.artist ?? null,
          albumCoverUrl: row?.cover ?? null,
          spotifyTrackId,
          spotifyAlbumId: null,
          deviceName: current.device?.name ?? null,
        },
      })
    }
    await stopAtQueueEnd()
  },

  /** Warm the tail's URIs while the user is looking at the queue, so a tap costs no request. */
  prefetch(): void {
    void warmQueueUris()
  },

  /** Adopt whatever is actually playing — call when a player surface becomes visible. */
  syncFromLive,

  /** Read what is playing THROUGH the session — see `observeLive()`. */
  observeLive,

  /** Watch for changes made in another Spotify client — see `armExternalWatch`. */
  watchExternalPlayback,

  /**
   * Whether the session itself will confirm the current track's natural end — its
   * boundary timer is armed or its completion burst is running. A consumer with its
   * own end detection (the lyrics viewer) defers to it rather than reading twice.
   */
  boundaryConfirmationPending(): boolean {
    return boundaryConfirmationPending()
  },

  /** Closing or hiding the video must stop its audio immediately. */
  stopYouTube(): void {
    if (getActiveProvider() !== 'youtube')
      return
    closeYouTubePlayer()
    clearBoundaryCheck()
    authoritativePatch({ currentItemId: null, external: null, playing: false, anchor: null, durationMs: null, busy: false, rung: null, notice: null })
  },

  resolveCapability,

  recordControlFailure,

  loadLiked,

  toggleLiked,

  setMode,

  seekTo,

  jumpToSpotifyQueue,

  refreshDevices,

  transferTo,

  setDevice(device: PlaybackDevice | null): void {
    patch({ device })
  },

  dismissNotice(): void {
    patch({ notice: null })
  },

  /**
   * Put one sentence on the shipped notice channel from OUTSIDE the session.
   *
   * Added by ARCH-playback-authority-convergence Step 3 for exactly one caller:
   * `openPlaybackLyrics`, which could fail (a URI it could not resolve) and had
   * nowhere to say so, so it simply `return`ed and the 가사 button did nothing.
   * A failure with no channel is the G-family bug; this is the channel, and it is
   * the one every playback surface already renders.
   */
  reportNotice(notice: SessionNotice): void {
    patch({ notice })
  },

  /**
   * Move playback authority to THIS tab.
   *
   * ARCH-playback-authority-convergence Step 2 reverses the order: the lease now
   * FOLLOWS the move instead of preceding it. What shipped took the lease first and
   * then looked for a row to play, which meant that during `external` playback —
   * where `rowIndex` is -1 by construction — the lease moved and the audio did not.
   * The member pressed 재생 제어 가져오기, the banner went away, and nothing they
   * could see had changed hands. A takeover that fails now leaves the previous
   * owner intact rather than orphaning the session between two tabs.
   *
   * What "move" means depends on where the sound actually IS, which `ownerRung`
   * already records:
   *   · queue-anchored → reissue our own tail from here, playhead preserved. This
   *     tab becomes the issuer, which is what authority over a queue consists of.
   *   · external on the in-page rung → the audio lives inside the OTHER TAB's SDK
   *     device and dies with its lease, so it has to be transferred here first.
   *   · external on a Connect device → the audio is on a speaker or a phone; it
   *     belongs to the account, not to any tab. Nothing needs to move, and moving
   *     it anyway would drag the member from their speaker into a quality-limited
   *     browser device they never asked for, discarding the album context with it.
   */
  async takeOver(): Promise<void> {
    // WHERE THE SOUND IS decides what "move" means — not whether our queue happens
    // to be driving it. `ownerRung === 'in-page'` is the only signal that separates
    // "inside the other TAB" from "on a speaker", and it is also exactly the
    // condition under which the banner offering this action renders at all
    // (`canControlPlayback`), so it is the common case, not the exotic one.
    //
    // Branching on `rowIndex` first would get this backwards: queue-anchored
    // playback would re-issue our tail while the audio stayed in the tab being
    // deposed — a `play` with no `device_id` targets whatever Connect device is
    // active, which IS that tab's SDK device. The lease would move, the sound would
    // not, and this tab would then publish `ownerRung: 'remote'` for audio that is
    // still quality-limited and still dies with the other tab.
    if (current.ownerRung === 'in-page' && (current.currentItemId !== null || current.external !== null)) {
      const r = await transferPlayback('', { raiseInPageFirst: true })
      if (!r.ok) {
        patch({ notice: { tone: 'error', message: TAKEOVER_FAILED, reason: r.reason } })
        return
      }
      // Only a transfer that worked promotes the lease. A device transfer carries
      // the context and the playhead with it, so there is nothing to reissue and
      // nothing to seek — which is also why this path does not go through
      // `reissueFromCurrent`: that would restart the track and, worse, route its
      // `seekTo` through `gate()` while this tab is still a mirror, forwarding the
      // position restore to the very tab being deposed.
      await playbackOwnership.ensureOwner()
      await refreshDevices()
      // `rung`, `degraded` and the 음질 제한 sentence need no patch here: the owner
      // broadcast them and `applyBroadcastState` already wrote them into this tab,
      // and the device this transfer raised is in-page exactly as the owner's was.
      await syncFromLive()
      return
    }
    // The audio is on a Connect device, or nothing is sounding: it belongs to the
    // account, not to any tab. The claim IS the whole action, and adopting
    // afterwards is what makes this tab's transport describe the same playback the
    // old owner's did.
    if (!await playbackOwnership.ensureOwner())
      return
    await syncFromLive()
  },

  /**
   * Reset every piece of in-memory session state.
   *
   * Used as a test seam, and — since FIX-auth-identity-lifecycle Step 1 — as the
   * account boundary (see `resetForAccountChange` below). Both want the same thing:
   * nothing about what account A was playing may survive into account B's session.
   */
  __reset(): void {
    adoptionGeneration++
    liveSync = null
    closeYouTubePlayer()
    clearBoundaryCheck()
    clearDiscoveryRetry()
    resetCompletionBurst()
    resetExternalWatch()
    clearReissue()
    issuedTail = null
    queueDirty = false
    anchorAmbiguous = false
    capabilityInflight = null
    likedTrackId = null
    libraryBusy = false
    reissueBusyTries = 0
    __resetPlaybackIntents()
    playbackChangeAdoption = null
    adoptionDirty = false
    const ownership = playbackOwnership.getSnapshot()
    current = {
      ...EMPTY,
      isOwner: ownership.isOwner,
      ownerPresent: ownership.ownerPresent,
    }
    emit()
  },
}

/**
 * FIX-auth-identity-lifecycle Step 1 — the account boundary for the playback session.
 *
 * The session is a module singleton on a `transition:persist`ed layout, so an account
 * change in another tab reaches it as a `storage` event and nothing else: without this
 * it would keep showing — and keep letting the user command — the previous account's
 * playback. `ownership.ts` drops the lease and rejects the old account's bus messages;
 * this drops the state those messages used to populate.
 *
 * The Spotify reconnect hint goes with it. It is a per-account answer to "should we
 * try to resume the in-page player?", and carrying account A's yes into account B
 * makes B's first page load attempt a device handoff it never asked for.
 */
function resetForAccountChange(): void {
  writeReconnectFlag(false)
  playbackSession.__reset()
}

if (typeof window !== 'undefined')
  subscribeAuthIdentity(resetForAccountChange)

/** Current estimated position, in ms, from the anchor. */
function positionNow(): number {
  const a = current.anchor
  if (!a)
    return 0
  return current.playing ? a.ms + (performance.now() - a.wallMs) : a.ms
}

// ── rung-1 boundary check ──────────────────────────────────────────────────────
// Rung 2 (in-page SDK) gets a real push signal for "the track changed" —
// `player_state_changed`, wired in `spotifyPlayback.ts`. Rung 1 (Connect remote —
// the RFC's own words: "everything the owner actually uses is on this row") gets
// NONE: the device is not in this tab, so nothing here fires when a track ends
// naturally on it. D28 forbids a polling loop, not a single scheduled read at a
// known boundary — T3 already licenses "reads that are 1:1 with... a track
// boundary". This schedules exactly one `setTimeout` per track (cleared and
// re-armed at every real boundary: play, pause, skip, adopt), never a repeating
// interval, and the read it fires is the ordinary `adoptLive()` every other
// trigger uses — which verifies against a real read before treating anything as
// finished, so a wrong guess here costs one redundant read, not a false removal.
//
// `BOUNDARY_BUFFER_MS` is defined above `adoptLive()` now (BUG-26 reuses it there).
let boundaryTimer: ReturnType<typeof setTimeout> | null = null

function clearBoundaryCheck(): void {
  if (boundaryTimer !== null) {
    clearTimeout(boundaryTimer)
    boundaryTimer = null
  }
}

/**
 * Whether this tab has to ASK Spotify about the end of the current track.
 *
 * OPS-project-stabilization Step 2A (finding A3). This used to be
 * `isOwner && rung === 'remote'`, and both halves are set only by a play command
 * from this site. Playback already running on a phone when the member opens the
 * home page is adopted with no owner and `rung: null` — so nothing confirmed its
 * end, and the player and lyrics stayed on the finished song. The question is not
 * who started the audio but whether a push signal will report the end: only an
 * in-page SDK device — see `soundsInThisTab()` — has one. And the read belongs to the tab
 * allowed to adopt — the owner, or any tab while nobody owns playback.
 */
function needsBoundaryRead(): boolean {
  return isReader() && !soundsInThisTab() && current.playing
}

/**
 * Where the audio is NOW. `rung` only remembers the last play this site started,
 * so after a member moves playback from this tab to their phone it still says
 * `'in-page'` while no SDK event will ever report the phone's song ending. The
 * adopted device says where it actually is; `rung` decides only until a read has
 * named one.
 */
function soundsInThisTab(): boolean {
  if (current.activeDeviceId != null)
    return current.activeDeviceId === getInPageDeviceId()
  return current.rung === 'in-page'
}

/** How much of the current track is left by our clock; null when its length is unknown. */
function remainingMs(): number | null {
  const row = queueRows()[rowIndex(current.currentItemId)]
  const duration = current.durationMs ?? (row?.durationSec != null ? row.durationSec * 1000 : null)
  return duration == null ? null : duration - positionNow()
}

function scheduleBoundaryCheck(): void {
  clearBoundaryCheck()
  if (!needsBoundaryRead())
    return
  const row = queueRows()[rowIndex(current.currentItemId)] ?? null
  const remaining = remainingMs()
  if (remaining == null)
    return
  const delay = Math.max(500, remaining + BOUNDARY_BUFFER_MS)
  const endingUri = currentSpotifyUri()
  boundaryTimer = setTimeout(() => {
    boundaryTimer = null
    if (!needsBoundaryRead())
      return
    // Without a lease, every open tab of this account is a reader. Only visible
    // ones spend the read; a hidden one catches up through the lifecycle's
    // visibility read when it comes back.
    if (!current.isOwner && document.visibilityState === 'hidden')
      return
    void confirmCompletion(endingUri, row)
  }, delay)
}

/**
 * ARCH-playback-authority-convergence Step 1 — the natural boundary gets the same
 * bounded burst every explicit transport already had.
 *
 * The single read this replaces lost exactly the race `confirmTransport` was
 * written for, and lost it silently: Spotify answers `GET /me/player` with the
 * PREVIOUS track for a beat after it has moved on, that stale read looks like an
 * ordinary same-track read, and nothing asks again. An explicit ⏭ had a
 * confirmation loop since 2026-08-02; the natural end of a track — the far more
 * common transition — did not.
 *
 * "Settled" is two outcomes, not one, because a track can legitimately end into
 * either of them:
 *   · a DIFFERENT track is playing — ordinary advance;
 *   · the SAME track at a position near zero — repeat-one restarted it. That is a
 *     new playback epoch even though the identity never changed, and treating it as
 *     "not settled yet" would spin the whole budget on a correct answer.
 *
 * `idle` used to be a third. It is not an answer at a boundary (OPS-project-
 * stabilization Step 2A): Connect reports a transitional idle for a beat between
 * two tracks, and a burst that settled on it stopped asking while B was about to
 * start — the session, and a lyrics viewer deferring to it, then showed nothing
 * forever. An idle that outlasts the whole budget is the genuine stop, and the last
 * read has already adopted it.
 *
 * Still not polling (D28): it runs once per track boundary, behind a real end, and
 * it stops the moment Spotify agrees.
 */
const COMPLETION_CONFIRM_TRIES = 4
const COMPLETION_CONFIRM_GAP_MS = 500
/**
 * A same-track read below this position, after the track was expected to END, is a
 * restart rather than a stale read — nothing else puts a playhead back near zero at
 * a boundary. Generous on purpose: it only has to separate "≈0" from "≈duration".
 */
export const EPOCH_RESTART_MS = 5_000

/**
 * The burst `confirmCompletion()` is spending, or null. Read by
 * `boundaryConfirmationPending()` so the lyrics viewer does not run a second burst
 * over the same boundary (OPS-project-stabilization Step 2A). A token rather than a
 * boolean: a burst that outlives `__reset` must not clear a newer burst's claim.
 */
let completionBurst: object | null = null

function boundaryConfirmationPending(): boolean {
  return boundaryTimer !== null || completionBurst !== null
}

function completionBurstRunning(): boolean {
  return completionBurst !== null
}

function resetCompletionBurst(): void {
  completionBurst = null
}

async function confirmCompletion(endingUri: string | null, row: BoardAlbum | null = null): Promise<void> {
  const burst = {}
  completionBurst = burst
  try {
    // The ending song's uri is what the burst waits to see replaced. A tab that
    // was a mirror until now (finding A3) may never have warmed it, and a null
    // here settles on the very first — stale — read. Warm it and ask again.
    // Named from the row that ended, not from whatever the session holds by now.
    let ending = endingUri
    if (ending == null && row?.trackId) {
      const uri = await warmAnchorUri(row.trackId)
      ending = uri?.startsWith('spotify:track:') ? uri : null
    }
    await runCompletionBurst(ending)
  }
  finally {
    if (completionBurst === burst)
      completionBurst = null
  }
}

async function runCompletionBurst(endingUri: string | null): Promise<void> {
  let last: LivePlayback | null = null
  await confirmTransport(
    async () => {
      last = await adoptLive()
    },
    () => {
      const live: LivePlayback | null = last
      if (!live || live.state === 'unavailable' || live.state === 'idle')
        return false
      const uri = liveUriOf(live)
      if (endingUri == null || uri !== endingUri)
        return true
      // Same track. Only a rewound playhead means a new epoch (repeat-one);
      // still sitting at the end means Spotify simply has not advanced yet.
      return (live.progressMs ?? 0) < EPOCH_RESTART_MS
    },
    { tries: COMPLETION_CONFIRM_TRIES, gapMs: COMPLETION_CONFIRM_GAP_MS },
  )
}

// ── external watch (OPS-project-stabilization Step 2A, OQ2) ──────────────────────
// The one REGULAR read in this file, and the one exception to "D28 — no polling".
// Owner decision 2026-10-01; the owning record is OPS-project-stabilization finding E.
//
// Why it exists: a skip, seek or pause made in another Spotify client reaches a
// visible tab through no event at all — the Web API has no push for a device that is
// not this tab's own SDK player. Until now the old song's ESTIMATED end was the first
// moment anything asked, so the lyrics viewer could show song A over song B for the
// rest of A's length.
//
// What keeps it narrow:
//   · it runs only while a surface asked for it (the open lyrics viewer, or the
//     global bar while it shows a song — owner decision 2026-10-06), the page
//     is visible, this tab may adopt, a track is known, and the audio is NOT this
//     tab's SDK device (which pushes). Any of those false → no timer exists;
//   · it is quiet. A read that agrees with the session changes nothing — no patch,
//     no re-anchor. The 2026-08-01 rule ("싱크는 한번 맞으면 안 바뀌는게 맞아") stands:
//     only an observed EVENT — another track, a play/pause flip, a position off by
//     more than `EXTERNAL_SEEK_TOLERANCE_MS` — moves the anchor;
//   · a paused track is watched for `EXTERNAL_PAUSED_WATCH_MS` and then left alone,
//     so a tab parked on a paused song stops asking;
//   · it stops on an answer asking again cannot fix (401/403/429) and after
//     `EXTERNAL_WATCH_FAILURE_BUDGET` failures in a row, until some other read —
//     a lifecycle event, a press — gets an answer.
//
// The mini window asks with `whileIdle` (owner decision 2026-12-24). It is left open
// with nothing else to wake it, so it is also watched while nothing is known or a
// pause has outlasted the limit, every `EXTERNAL_IDLE_INTERVAL_MS`, and a stopped
// watch asks again after `EXTERNAL_BLOCKED_RETRY_MS` instead of waiting for a press.
export const EXTERNAL_WATCH_INTERVAL_MS = 10_000
export const EXTERNAL_IDLE_INTERVAL_MS = 5_000
export const EXTERNAL_BLOCKED_RETRY_MS = 60_000
export const EXTERNAL_SEEK_TOLERANCE_MS = 2_000
export const EXTERNAL_PAUSED_WATCH_MS = 5 * 60_000
export const EXTERNAL_WATCH_FAILURE_BUDGET = 3

function clearExternalWatch(): void {
  if (externalWatchTimer !== null) {
    clearTimeout(externalWatchTimer)
    externalWatchTimer = null
  }
}

/** This tab may read, and nothing else tells it what is sounding. */
function mayReadExternal(): boolean {
  return externalWatchers.size > 0 && document.visibilityState !== 'hidden' && getActiveProvider() !== 'youtube' && isReader() && !soundsInThisTab()
}

/** A mini window in a second browser tab may not read: the owner tab, perhaps hidden, does. */
function asksOwnerWhileIdle(): boolean {
  return idleWatchers.size > 0 && !isReader() && !current.playing && document.visibilityState !== 'hidden' && getActiveProvider() !== 'youtube'
}

/** How long until the next read; null when there must not be one. */
function externalWatchDelay(): number | null {
  if (asksOwnerWhileIdle())
    return EXTERNAL_IDLE_INTERVAL_MS
  if (!mayReadExternal())
    return null
  if (externalWatchBlocked)
    return idleWatchers.size > 0 ? EXTERNAL_BLOCKED_RETRY_MS : null
  if (current.playing)
    return EXTERNAL_WATCH_INTERVAL_MS
  if (idleWatchers.size > 0)
    return EXTERNAL_IDLE_INTERVAL_MS
  // Paused, or nothing known at all — `armExternalWatch` keeps the stamp null for
  // the latter, so an idle session is never watched.
  return externalPausedSinceMs != null && performance.now() - externalPausedSinceMs < EXTERNAL_PAUSED_WATCH_MS ? EXTERNAL_WATCH_INTERVAL_MS : null
}

/** Re-decide the timer. Called on every state change, so it must stay cheap. */
function armExternalWatch(): void {
  if (externalWatchers.size === 0)
    return
  if (current.playing || nothingKnown())
    externalPausedSinceMs = null
  else
    externalPausedSinceMs ??= performance.now()
  const delay = externalWatchDelay()
  if (delay === null) {
    clearExternalWatch()
    return
  }
  if (externalWatchTimer === null && !externalWatchReading)
    externalWatchTimer = setTimeout(externalWatchTick, delay)
}

/** Any answer from Spotify restarts the interval and lifts a stop. */
function externalAnswered(): void {
  externalWatchFailures = 0
  externalWatchBlocked = false
  clearExternalWatch()
  armExternalWatch()
}

/** Something else is already asking, or about to hold the fresher truth. */
function settlingPlayback(): boolean {
  return current.busy || current.transportBusy || completionBurstRunning() || liveSync !== null || playbackChangeAdoption !== null
}

function externalChange(live: Extract<LivePlayback, { state: 'playing' | 'paused' }>): boolean {
  if (live.trackId !== currentSpotifyTrackId())
    return true
  if ((live.state === 'playing') !== current.playing)
    return true
  const a = current.anchor
  if (!a || typeof live.progressMs !== 'number')
    return false
  const expected = current.playing ? a.ms + (live.readAtMs - a.wallMs) : a.ms
  return Math.abs(live.progressMs - expected) > EXTERNAL_SEEK_TOLERANCE_MS
}

async function externalWatchTick(): Promise<void> {
  externalWatchTimer = null
  if (externalWatchDelay() === null)
    return
  if (asksOwnerWhileIdle())
    playbackOwnership.post({ type: 'sync-request' })
  else if (!settlingPlayback())
    await readExternal()
  armExternalWatch()
}

/**
 * Read once and adopt only a change. False when the answer agreed with the session,
 * so a caller that KNOWS something changed can ask again; true when asking again
 * would add nothing (adopted, superseded) or the read failed: the watch owns retries.
 */
async function readExternal(): Promise<boolean> {
  const seq = localWriteSeq
  const generation = adoptionGeneration
  const provider = providerStore.getSnapshot()
  externalWatchReading = true
  let live: LivePlayback
  try {
    live = await readLivePlayback()
  }
  finally {
    externalWatchReading = false
  }
  // The same fences an adoption has: a newer write, adoption or provider wins.
  const superseded = localWriteSeq !== seq || adoptionGeneration !== generation || providerStore.getSnapshot() !== provider || settlingPlayback()
  if (superseded || !mayReadExternal())
    return true
  if (live.state === 'unavailable') {
    externalWatchFailures++
    if (!live.retryable || externalWatchFailures >= EXTERNAL_WATCH_FAILURE_BUDGET)
      externalWatchBlocked = true
    return true
  }
  externalWatchFailures = 0
  if (externalWatchBlocked)
    externalAnswered()
  if (live.state === 'idle') {
    if (nothingKnown()) {
      clearDiscoveryRetry()
      if (current.discoveryFailed)
        patch({ discoveryFailed: false })
      return false
    }
    // Not adopted on one read: Connect reports a transitional idle between two
    // tracks, and adopting it would end this watch while the next song starts.
    // The boundary burst already knows how to tell that from a real stop.
    const i = rowIndex(current.currentItemId)
    await confirmCompletion(currentSpotifyUri(), i < 0 ? null : queueRows()[i] ?? null)
    return true
  }
  if (!externalChange(live)) {
    // Same song, but it still says where the sound is and that a device exists.
    noteActiveDevice(live.deviceId ?? null)
    deviceSeen()
    return false
  }
  await adoptWithPrefetch(live)
  return true
}

// ── playback signal (owner decision 2026-12-24) ──────────────────────────────────
// The Buckit Mini desktop app hears from Windows the moment the Spotify app on this
// PC changes track or play state, and dispatches `PLAYBACK_SIGNAL_EVENT`. It carries
// no payload: Windows knows no Spotify track id, so the answer still comes from
// Spotify, through the same quiet compare-then-adopt read the watch makes.
//
// Spotify's API can trail its own app, so a read that still agrees with the session
// is asked again, at these times after the signal. The first change ends it.
//
// The member's own press raises the same signal, and a read right after it can return
// the state the press just left — adopting that would flip the button back. A read is
// therefore skipped while a command settles and for `LOCAL_WRITE_SETTLE_MS` after it;
// the last one falls outside that window and checks the result once.
export const PLAYBACK_SIGNAL_EVENT = 'buckit:media-changed'
export const PLAYBACK_SIGNAL_READS_MS = [0, 600, 1_500, 3_000] as const
export const LOCAL_WRITE_SETTLE_MS = 2_000
/** Signals closer together than this (a run of skips) wait for the second read. */
const PLAYBACK_SIGNAL_FLOOR_MS = 1_000
/** Spotify's longest crossfade. */
const CROSSFADE_MAX_MS = 12_000

/**
 * A queue row about to finish. With a crossfade the next song starts, and signals,
 * seconds before this row's end; read then, `adoptLive()` would take the change for a
 * skip and keep the finished row. The boundary check reads just after the end instead.
 */
function endingSoon(): boolean {
  const left = remainingMs()
  return current.currentItemId != null && current.playing && left != null && left > BOUNDARY_BUFFER_MS && left <= CROSSFADE_MAX_MS + BOUNDARY_BUFFER_MS
}

async function onPlaybackSignal(): Promise<void> {
  const run = ++playbackSignalRun
  const signalledAt = performance.now()
  const track = currentSpotifyTrackId()
  const { playing } = current
  for (const at of PLAYBACK_SIGNAL_READS_MS) {
    const wait = signalledAt + at - performance.now()
    if (wait > 0)
      await new Promise(resolve => setTimeout(resolve, wait))
    // A newer signal took over, or the change already arrived some other way.
    if (run !== playbackSignalRun || !mayReadExternal() || currentSpotifyTrackId() !== track || current.playing !== playing)
      return
    const now = performance.now()
    if (settlingPlayback() || endingSoon() || now - lastLocalWriteMs < LOCAL_WRITE_SETTLE_MS || (at === 0 && now - lastSignalReadMs < PLAYBACK_SIGNAL_FLOOR_MS))
      continue
    lastSignalReadMs = now
    const done = await readExternal()
    armExternalWatch()
    if (done)
      return
  }
}

/**
 * Ask for the external watch while a surface that shows WHICH song is playing is
 * up (the lyrics viewer, the global bar). Returns the release. Ref-counted: two
 * surfaces share one timer. `whileIdle` is the mini window's. See the block header.
 */
function watchExternalPlayback({ whileIdle = false } = {}): () => void {
  const watcher = Symbol('external watch')
  if (externalWatchers.size === 0) {
    document.addEventListener('visibilitychange', armExternalWatch)
    window.addEventListener(PLAYBACK_SIGNAL_EVENT, onPlaybackSignal)
  }
  externalWatchers.add(watcher)
  if (whileIdle)
    idleWatchers.add(watcher)
  armExternalWatch()
  return () => {
    externalWatchers.delete(watcher)
    idleWatchers.delete(watcher)
    if (externalWatchers.size === 0) {
      document.removeEventListener('visibilitychange', armExternalWatch)
      window.removeEventListener(PLAYBACK_SIGNAL_EVENT, onPlaybackSignal)
      clearExternalWatch()
      externalPausedSinceMs = null
    }
  }
}

function resetExternalWatch(): void {
  clearExternalWatch()
  externalWatchFailures = 0
  externalWatchBlocked = false
  externalWatchReading = false
  externalPausedSinceMs = null
  playbackSignalRun++
  lastSignalReadMs = Number.NEGATIVE_INFINITY
  lastLocalWriteMs = Number.NEGATIVE_INFINITY
}

/**
 * BUG-27: next()/previous() during `external` playback (playing, but not anchored
 * to a queue row — `currentItemId` is null in this state too, same as truly idle).
 * There is no row to advance to, so the only correct action is the same raw
 * transport command `togglePlay()` already sends for this state — "anything we can
 * SEE, we can control" applies to skip exactly as much as it does to pause.
 */
async function externalAdvance(cause: 'next' | 'previous'): Promise<void> {
  if (!current.isOwner && !await gate({ kind: cause }))
    return
  // Coalesced through `next`/`previous`, so no `busy` — see `runSeek`.
  const r = await sendPlayerCommand({ kind: cause })
  if (r.ok) {
    deviceSeen()
    rememberSpotifyTransportProbe('available')
    // The event's own read is discarded by the write below, and a mirror that
    // forwarded this press cannot read for itself. Late, like `skipTo`'s.
    setTimeout(() => void syncFromLive(), SKIP_CONFIRM_MS)
  }
  else {
    recordControlFailure(r)
  }
  authoritativePatch({ notice: r.ok ? null : noticeForCommand(r) })
  if (isRestricted(r))
    void syncFromLive()
}

function clearNowPlaying(): void {
  clearBoundaryCheck()
  authoritativePatch({ currentItemId: null, external: null, playing: false, anchor: null, rung: null, degraded: false })
}

/**
 * Nothing follows the song the member left. Stop the sound before taking the bar
 * away; if the pause fails, the bar and its controls stay with the song.
 */
async function stopAtQueueEnd(): Promise<void> {
  if (current.playing) {
    const r = await sendPlaying(false)
    if (!r.ok) {
      recordControlFailure(r)
      authoritativePatch({ notice: noticeForCommand(r) })
      return
    }
  }
  clearNowPlaying()
}

/**
 * Move off the current row.
 *
 * `completed` deletes the finished row first (T2), `skip` leaves it in place — a
 * user pressing ⏭ is navigating, not discarding. Both then play whatever now sits
 * at the current position.
 */
async function advance(cause: 'completed' | 'skip'): Promise<void> {
  const rows = queueRows()
  const i = rowIndex(current.currentItemId)
  if (i < 0)
    return

  if (cause === 'completed') {
    const done = rows[i]
    const { bucket } = playbackQueue()
    if (bucket && done) {
      try {
        await deleteBucketItem(bucket.id, done.itemId)
        // Membership delete only — the source album/track is untouched. The
        // non-destructive-membership invariant still holds.
        bucketStore.setTree(
          bucketStore.getTree().map(b =>
            b.id === bucket.id ? { ...b, albums: b.albums.filter(a => a.itemId !== done.itemId) } : b,
          ),
        )
      }
      catch {
        // The row could not be removed. Advance anyway rather than replaying the
        // finished track — a stuck delete must not trap playback on one song.
      }
    }
  }

  const after = queueRows()
  // After a completion the finished row is gone, so index `i` IS the next track.
  // After a skip it is still there, so the next track is `i + 1`.
  const nextIdx = cause === 'completed' ? i : i + 1
  if (nextIdx >= after.length) {
    // A completed last song has already stopped by itself.
    if (cause === 'completed')
      clearNowPlaying()
    else
      await stopAtQueueEnd()
    return
  }
  if (cause === 'completed')
    await playFrom(nextIdx, { confirmRemote: false })
  else
    await skipTo(nextIdx)
}

/** The latest forwarded `play-at`, so an earlier one still reading the tree gives way to it. */
let playAtPress = 0

/**
 * A mirror asked for a row of its own tree, which this tab's cached copy may not have
 * yet (it was queued over there). Read the tree ONCE and look again; a row still
 * missing after that is gone, and `playAt` leaves it alone.
 */
async function playAtForMirror(itemId: string): Promise<void> {
  const press = ++playAtPress
  if (rowIndex(itemId) < 0) {
    await bucketStore.ensureFresh(true)
    if (press !== playAtPress || !current.isOwner)
      return
  }
  await playbackSession.playAt(itemId)
}

const TRANSFER_FAILED = '기기를 바꾸지 못했어요. 잠시 후 다시 시도해 주세요'

/** The picker that asked is in another tab and closed on "sent", so a failure is said here. */
async function transferForMirror(deviceId: string, keepPaused: boolean | undefined): Promise<void> {
  const r = await playbackSession.transferTo(deviceId, { keepPaused })
  if (r.ok) {
    if (current.notice?.message === TRANSFER_FAILED)
      patch({ notice: null })
  }
  else if (r.reason !== 'forwarded') {
    const message = r.reason === 'no-capability' ? '기기 전환은 Spotify Premium이 필요해요' : TRANSFER_FAILED
    patch({ notice: { tone: 'error', message, reason: r.reason } })
  }
}

async function executeCommand(command: SessionCommand): Promise<void> {
  if (!current.isOwner)
    return
  if (command.kind === 'play-at')
    await playAtForMirror(command.itemId)
  else if (command.kind === 'toggle-play')
    await playbackSession.togglePlay()
  else if (command.kind === 'seek')
    await playbackSession.seekTo(command.positionMs)
  else if (command.kind === 'next')
    await playbackSession.next()
  else if (command.kind === 'previous')
    await playbackSession.previous()
  else if (command.kind === 'mode')
    await playbackSession.setMode(command.cmd)
  else if (command.kind === 'transfer')
    await transferForMirror(command.deviceId, command.keepPaused)
  else if (command.kind === 'refresh-devices')
    await playbackSession.refreshDevices()
  else
    await playbackSession.jumpToSpotifyQueue(command.items, command.index, command.context)
}

function syncOwnership(): void {
  const ownership = playbackOwnership.getSnapshot()
  const wasOwner = current.isOwner
  if (wasOwner !== ownership.isOwner) {
    adoptionGeneration++
    liveSync = null
  }
  if (wasOwner && !ownership.isOwner)
    playbackSession.stopYouTube()
  const ownerArrived = !current.ownerPresent && ownership.ownerPresent
  const ownerLeft = current.ownerPresent && !ownership.ownerPresent
  const ownerRung = ownership.isOwner ?
    current.rung :
    ownership.ownerPresent ?
      (wasOwner ? current.rung : current.ownerRung) :
      null
  patch({
    isOwner: ownership.isOwner,
    ownerPresent: ownership.ownerPresent,
    ownerRung,
  })
  // Only the owner schedules a boundary check (same reasoning as `adoptLive`
  // being owner-only) — losing ownership must not leave a stale timer armed to
  // fire in a tab that is now a mirror.
  // Ownerless tabs read too (finding A3), so "may this tab read" is the test, and a
  // change in it — an owner arriving elsewhere, or leaving — re-decides the timer.
  if (!isReader()) {
    clearBoundaryCheck()
    clearDiscoveryRetry()
    // A mirror never reads, so this tab's failure is no longer the one to show.
    if (current.discoveryFailed)
      patch({ discoveryFailed: false })
  }
  else if (wasOwner !== ownership.isOwner || ownerLeft) {
    scheduleBoundaryCheck()
  }
  // ARCH-playback-authority-convergence Step 2. A mirror keeps `issuedTail` level
  // with what it can see and never owes anything, because it never writes
  // playback. On promotion that assumption expires: the previous owner may have
  // gone away with a reorder it never executed. Re-derive the debt from the
  // visible order rather than inheriting "clean" — the tab that now owns playback
  // is the tab that owes the invariant.
  if (!wasOwner && ownership.isOwner) {
    // A mirror keeps `issuedTail` level with what it can see, because it never
    // writes playback and has no way to learn what the OWNER actually issued. On
    // promotion that baseline stops being a fact and becomes a guess, so it is
    // dropped: whatever the next member edit produces will differ from `null` and
    // will be reissued, even an edit that lands back on the order this tab was
    // looking at as a mirror.
    //
    // Deliberately not reissuing right here. The honest reading is that the
    // executing list is now UNKNOWN, and the two ways to resolve that both cost
    // something: reissuing charges an audible restart for every handoff — including
    // `takeOver`'s, which has just moved the audio here with its playhead intact —
    // while waiting charges nothing and ends the divergence at the member's next
    // action. The limit is real and recorded in the RFC: a promoted tab that is
    // never edited again plays out the list the previous owner left.
    issuedTail = null
    clearReissue()
  }
  if (!ownership.isOwner && (wasOwner || ownerArrived))
    playbackOwnership.post({ type: 'sync-request' })
}

function handleOwnershipMessage(message: OwnershipMessage): void {
  if (message.type === 'state') {
    const owner = playbackOwnership.getSnapshot()
    if (!current.isOwner && owner.ownerTabId === message.from)
      applyBroadcastState(message.state)
  }
  else if (message.type === 'command') {
    void executeCommand(message.cmd as SessionCommand)
  }
  else if (message.type === 'sync-request' && current.isOwner) {
    void syncFromLive().then(() => {
      if (current.isOwner)
        broadcastState()
    })
  }
}

playbackOwnership.subscribe(syncOwnership)
playbackOwnership.onMessage(handleOwnershipMessage)
// ARCH-playback-authority-convergence Step 2 — every queue mutation lands here.
// Registered at module scope for the same reason the transport echo below is: the
// session is a singleton and both player forms share it.
bucketStore.subscribe(onQueueChanged)
if (!current.isOwner)
  playbackOwnership.post({ type: 'sync-request' })

/**
 * LEADING + TRAILING coalescing of the transport echo
 * (ARCH-playback-authority-convergence Step 1).
 *
 * The event says "something changed", not what — so ASK. What is new is that the
 * LAST change can no longer be lost. Before this, every event fired its own
 * `adoptLive()`, and `readLivePlayback()`'s single-flight dedupe then folded a
 * burst onto whichever read happened to be in flight: A → ⏭ B → ⏭ C inside one
 * round trip produced ONE read, started before B and C existed, and the session
 * settled on A or B and never asked again. (The lyrics viewer had the same bug in
 * its own shape — a 1.5s leading-edge floor with no trailing call.)
 *
 * So: the first event reconciles immediately; any event arriving while that
 * reconcile is in flight only sets `dirty`; and when it lands, a dirty flag buys
 * exactly ONE more read. Bounded by construction — a burst of any length costs two
 * reads, and the second is guaranteed to have started after the last event.
 */
function reconcileFromEvent(): void {
  if (playbackChangeAdoption) {
    adoptionDirty = true
    return
  }
  const adoption = adoptLive()
  playbackChangeAdoption = adoption
  void adoption.finally(() => {
    if (playbackChangeAdoption === adoption)
      playbackChangeAdoption = null
    if (adoptionDirty) {
      adoptionDirty = false
      reconcileFromEvent()
    }
  })
}

// ── transport echo ───────────────────────────────────────────────────────────
// `MYBLOG_PLAYBACK_CHANGED` fires for Connect plays AND (since front #342) for
// transport commands, so another surface pausing the same account is reflected here
// rather than leaving the panel claiming it is still playing. Registered once, at
// module scope, because the session is a singleton and both forms share it.
if (typeof window !== 'undefined')
  window.addEventListener(MYBLOG_PLAYBACK_CHANGED, reconcileFromEvent)
