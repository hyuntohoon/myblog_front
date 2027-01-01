import type { BoardAlbum, BoardBucket } from '@lib/buckets'
import type { OwnershipMessage, PlaybackOwnershipState, UnstampedOwnershipMessage } from '@lib/playback/ownership'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getAuthIdentity } from '@lib/authIdentity'
import { bucketStore } from '@lib/pocketBuckit/bucketStore'
import { MYBLOG_PLAYBACK_CHANGED } from '@lib/spotifyPlayback'
import { playbackQueue } from './queue'
import { EXTERNAL_BLOCKED_RETRY_MS, EXTERNAL_IDLE_INTERVAL_MS, EXTERNAL_PAUSED_WATCH_MS, EXTERNAL_SEEK_TOLERANCE_MS, EXTERNAL_WATCH_FAILURE_BUDGET, EXTERNAL_WATCH_INTERVAL_MS, LOCAL_WRITE_SETTLE_MS, PLAYBACK_SIGNAL_EVENT, PLAYBACK_SIGNAL_READS_MS, playbackSession, SKIP_CONFIRM_MS } from './session'

const mocks = vi.hoisted(() => ({
  deleteBucketItem: vi.fn(),
  addBucketPlayback: vi.fn(),
  expandAlbumTracks: vi.fn(),
  replacePlaybackQueue: vi.fn(),
  listBuckets: vi.fn(),
  play: vi.fn(),
  sendPlayerCommand: vi.fn(),
  sendPlaybackMode: vi.fn(),
  getStreamingToken: vi.fn(),
  getTrackLiked: vi.fn(),
  setTrackLiked: vi.fn(),
  listDevices: vi.fn(),
  transferPlayback: vi.fn(),
  rememberSpotifyLibraryProbe: vi.fn(),
  rememberSpotifyTransportProbe: vi.fn(),
  resolveTail: vi.fn(),
  prefetchUris: vi.fn(),
  cachedUri: vi.fn(),
  resolveUri: vi.fn(),
  rememberSpotifyUri: vi.fn(),
  readLivePlayback: vi.fn(),
  inPageDeviceId: null as string | null,
  noteActiveDevice: vi.fn(),
  ownershipState: {
    tabId: 'test-tab',
    isOwner: true,
    ownerTabId: 'test-tab',
    ownerPresent: true,
  } as PlaybackOwnershipState,
  ownershipListeners: new Set<() => void>(),
  ownershipMessageListeners: new Set<(message: OwnershipMessage) => void>(),
  ownershipPost: vi.fn(),
  ensureOwner: vi.fn(),
}))

vi.mock('@components/member/lyrics/playback.api', () => ({
  readLivePlayback: mocks.readLivePlayback,
}))

vi.mock('@lib/buckets', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lib/buckets')>()
  return {
    ...actual,
    deleteBucketItem: mocks.deleteBucketItem,
    addBucketPlayback: mocks.addBucketPlayback,
    expandAlbumTracks: mocks.expandAlbumTracks,
    replacePlaybackQueue: mocks.replacePlaybackQueue,
    listBuckets: mocks.listBuckets,
  }
})

vi.mock('@lib/spotifyPlayback', () => ({
  IN_PAGE_MESSAGE: '이 브라우저에서 재생 중 (음질 제한)',
  getInPageDeviceId: () => mocks.inPageDeviceId ?? null,
  noteActiveDevice: mocks.noteActiveDevice,
  MYBLOG_PLAYBACK_CHANGED: 'myblog:playback-changed',
  play: mocks.play,
  sendPlayerCommand: mocks.sendPlayerCommand,
  sendPlaybackMode: mocks.sendPlaybackMode,
  getStreamingToken: mocks.getStreamingToken,
  getTrackLiked: mocks.getTrackLiked,
  setTrackLiked: mocks.setTrackLiked,
  listDevices: mocks.listDevices,
  transferPlayback: mocks.transferPlayback,
}))

vi.mock('@lib/spotifyCapability', () => ({
  rememberSpotifyLibraryProbe: mocks.rememberSpotifyLibraryProbe,
  rememberSpotifyTransportProbe: mocks.rememberSpotifyTransportProbe,
}))

vi.mock('@lib/playback/uris', () => ({
  resolveTail: mocks.resolveTail,
  prefetchUris: mocks.prefetchUris,
  cachedUri: mocks.cachedUri,
  resolveUri: mocks.resolveUri,
  rememberSpotifyUri: mocks.rememberSpotifyUri,
}))

vi.mock('@lib/playback/ownership', () => ({
  playbackOwnership: {
    subscribe: (cb: () => void) => {
      mocks.ownershipListeners.add(cb)
      return () => mocks.ownershipListeners.delete(cb)
    },
    getSnapshot: () => mocks.ownershipState,
    getServerSnapshot: () => mocks.ownershipState,
    ensureOwner: mocks.ensureOwner,
    post: mocks.ownershipPost,
    onMessage: (cb: (message: OwnershipMessage) => void) => {
      mocks.ownershipMessageListeners.add(cb)
      return () => mocks.ownershipMessageListeners.delete(cb)
    },
  },
}))

const PLAYBACK_LAG_MS = 1_200
const WRITE_LAG_MS = 200

/** albumId → the track ids its expansion appends, in album order. */
let albumTracks: Record<string, string[]> = {}

/** A write that lands after the lag. A throwing `apply` REJECTS after it, like a failed request. */
function afterWriteLag<T>(apply: () => T): Promise<T> {
  return new Promise<T>((resolve, reject) => window.setTimeout(() => {
    try {
      resolve(apply())
    }
    catch (e) {
      reject(e)
    }
  }, WRITE_LAG_MS))
}
const OK = { ok: true, rung: 'remote', degraded: false, message: '재생을 시작했어요.' } as const
const IN_PAGE_OK = { ok: true, rung: 'in-page', degraded: true, message: '이 브라우저에서 재생 중 (음질 제한)' } as const
const FAILURE = {
  ok: false,
  reason: 'transient',
  message: '재생하지 못했어요. 잠시 후 다시 시도해 주세요.',
} as const

let nextPlayOutcome: typeof OK | typeof IN_PAGE_OK | typeof FAILURE

function row(id: string): BoardAlbum {
  return {
    itemId: id,
    itemType: 'playback',
    albumId: null,
    trackId: `track-${id}`,
    trackAlbumId: `album-${id}`,
    durationSec: 180,
    reviewTargetId: null,
    artistId: null,
    title: `Title ${id}`,
    artist: `Artist ${id}`,
    cover: null,
    year: null,
    alreadyReviewed: false,
    postId: null,
    researchSelected: false,
  }
}

function bucket(items: BoardAlbum[]): BoardBucket {
  return {
    id: 'playback-bucket',
    name: 'Playback Bucket',
    color: null,
    isDone: false,
    kind: 'playback_queue',
    type: 'general',
    isPublic: false,
    researchMode: 'off',
    albums: items,
    children: [],
  }
}

// Replacing the queue is the first path here that WRITES, so these tests need a
// server to write to: the store re-reads the tree after every append, and the whole
// question ("can this end with a half-erased queue?") only exists because the rows
// live server-side. `server` is that list; `listBuckets` serves it.
let server: BoardAlbum[] = []
let serverSeq = 0

/** Rows land server-side APPENDED, in call order — `position` is append order. */
function appendServerRow(trackId: string): BoardAlbum {
  serverSeq += 1
  const created = { ...row(`srv-${serverSeq}`), trackId, spotifyUri: `spotify:track:sp-${trackId}` }
  server = [...server, created]
  return created
}

/**
 * The server half of `PUT …/playback-queue`: one transaction that swaps every row,
 * or — when there is nothing to queue — touches nothing. Answers after the write
 * lag like every other write here, so a same-tick stub cannot hide a race.
 */
function replaceServerQueue(source: { albumId: string } | { trackIds: string[] }) {
  const incoming = 'albumId' in source ? (albumTracks[source.albumId] ?? []) : source.trackIds
  if (incoming.length === 0)
    return { items: [], displacedTrackIds: [] }
  const displacedTrackIds = server.flatMap(item => (item.trackId ? [item.trackId] : []))
  server = []
  const items = incoming.map(trackId => appendServerRow(trackId))
  return { items, displacedTrackIds }
}

function setQueue(items: BoardAlbum[]): void {
  server = [...items]
  bucketStore.setTree([bucket(server)])
}

/** A `readLivePlayback()` result naming a live/held track, shared across describes. */
function liveTrack(trackId: string, state: 'playing' | 'paused' = 'playing') {
  return {
    state,
    trackId,
    progressMs: 42_000,
    readAtMs: 1_000,
    durationMs: 240_000,
    track: 'Paranoid Android',
    artist: 'Radiohead',
    artists: [],
    album: 'OK Computer',
    albumSpotifyId: null,
    albumCoverUrl: null,
    deviceName: '거실 스피커',
    shuffle: null,
    repeat: null,
    volumePercent: null,
    contextUri: null,
    contextType: null,
  }
}

function queueTrackIds(): (string | null)[] {
  return playbackQueue().items.map(item => item.trackId)
}

/** Drain every modelled lag — the writes, the deletes, and Spotify's apply window. */
async function settleAll(): Promise<void> {
  await vi.advanceTimersByTimeAsync(30_000)
}

function setOwnership(patch: Partial<PlaybackOwnershipState>): void {
  Object.assign(mocks.ownershipState, patch)
  for (const cb of mocks.ownershipListeners) cb()
}

/**
 * Deliver a bus message to the session's ownership listener.
 *
 * `acct` is stamped here rather than at each call site: since
 * FIX-auth-identity-lifecycle Step 1 every envelope carries the sending account, and
 * `ownership.handleMessage` drops any whose account is not current — so a message that
 * reaches this listener at all has already been proven same-account. These tests mock
 * ownership away, so they supply the stamp the real transport would have applied.
 */
function receiveOwnership(message: UnstampedOwnershipMessage): void {
  const stamped = { ...message, acct: getAuthIdentity() } as OwnershipMessage
  for (const cb of mocks.ownershipMessageListeners) cb(stamped)
}

function queueIds(): string[] {
  return playbackQueue().items.map(item => item.itemId)
}

async function flushPlaybackStart(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}

async function finishPlayback<T>(pending: Promise<T>): Promise<T> {
  await vi.advanceTimersByTimeAsync(PLAYBACK_LAG_MS)
  return pending
}

async function startAt(itemId: string): Promise<void> {
  const pending = playbackSession.playAt(itemId)
  await flushPlaybackStart()
  expect(playbackSession.getSnapshot().busy).toBe(true)
  await finishPlayback(pending)
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  Object.assign(mocks.ownershipState, {
    tabId: 'test-tab',
    isOwner: true,
    ownerTabId: 'test-tab',
    ownerPresent: true,
  })
  mocks.ensureOwner.mockImplementation(async () => {
    setOwnership({ isOwner: true, ownerTabId: 'test-tab', ownerPresent: true })
    return true
  })
  nextPlayOutcome = OK
  mocks.inPageDeviceId = null
  serverSeq = 0
  server = []
  albumTracks = {}
  mocks.listBuckets.mockImplementation(async () => [bucket(server)])
  // Writes lag too, and shorter than playback's apply window on purpose: it is the
  // gap between "the rows changed" and "the player caught up" that a same-tick stub
  // erases, and the half-erased-queue question lives exactly in that gap.
  mocks.expandAlbumTracks.mockImplementation(async (_bucketId: string, albumId: string) =>
    afterWriteLag(() => (albumTracks[albumId] ?? []).map(trackId => appendServerRow(trackId))))
  mocks.addBucketPlayback.mockImplementation(async (_bucketId: string, trackId: string) =>
    afterWriteLag(() => ({ item: appendServerRow(trackId), conflict: false })))
  mocks.replacePlaybackQueue.mockImplementation(async (_bucketId: string, source: { albumId: string } | { trackIds: string[] }) =>
    afterWriteLag(() => replaceServerQueue(source)))
  // DELETE resolves on a microtask, unlike the appends: the transitions that shipped
  // before this step (completion, remove-current) drive it with microtask flushes and
  // are asserting playback ordering, not write latency.
  mocks.deleteBucketItem.mockImplementation(async (_bucketId: string, itemId: string) => {
    server = server.filter(item => item.itemId !== itemId)
  })
  mocks.resolveTail.mockImplementation(async (rows: Array<{ itemId: string, trackId: string }>) => ({
    resolved: rows.map(r => ({ ...r, uri: `provider:track:${r.trackId}` })),
    failed: [],
  }))
  mocks.prefetchUris.mockResolvedValue(undefined)
  mocks.cachedUri.mockImplementation((trackId: string) => `provider:track:${trackId}`)
  mocks.resolveUri.mockImplementation(async (trackId: string) => `provider:track:${trackId}`)
  mocks.readLivePlayback.mockResolvedValue({ state: 'idle' })
  // Spotify acknowledges the write before the player applies it. Every playback
  // stub keeps that stale-read window alive; fake timers keep the suite fast.
  mocks.play.mockImplementation(() => new Promise(resolve => window.setTimeout(() => resolve(nextPlayOutcome), PLAYBACK_LAG_MS)))
  mocks.sendPlayerCommand.mockImplementation(() => new Promise(resolve => window.setTimeout(() => resolve({ ok: true }), PLAYBACK_LAG_MS)))
  mocks.sendPlaybackMode.mockResolvedValue({ ok: true })
  mocks.getStreamingToken.mockResolvedValue({ ok: true, token: 'tok', expiresAt: Date.now() + 60_000 })
  mocks.getTrackLiked.mockResolvedValue({ ok: true, liked: false })
  mocks.setTrackLiked.mockResolvedValue({ ok: true })
  mocks.listDevices.mockResolvedValue({ ok: true, devices: [] })
  mocks.transferPlayback.mockResolvedValue({ ok: true })
  playbackSession.__reset()
  setQueue([])
})

describe('drop semantics', () => {
  it('starts the first track when a drop lands in an empty queue', async () => {
    setQueue([row('a')])

    const pending = playbackSession.onDropped()
    await flushPlaybackStart()

    expect(mocks.play).toHaveBeenCalledWith({ kind: 'uris', uris: ['provider:track:track-a'] })
    expect(playbackSession.getSnapshot()).toMatchObject({ busy: true, currentItemId: null, playing: false })
    await vi.advanceTimersByTimeAsync(PLAYBACK_LAG_MS - 1)
    expect(playbackSession.getSnapshot().currentItemId).toBeNull()

    await vi.advanceTimersByTimeAsync(1)
    await pending
    expect(playbackSession.getSnapshot()).toMatchObject({ busy: false, currentItemId: 'a', playing: true })
  })

  it.each(['playing', 'paused'] as const)('appends without interrupting while %s', async (mode) => {
    setQueue([row('a')])
    await startAt('a')
    if (mode === 'paused') {
      const pausing = playbackSession.togglePlay()
      // `transportBusy` since Step 3: ⏯ coalesces, so it no longer claims `busy`,
      // the flag that makes the surfaces render the controls disabled.
      expect(playbackSession.getSnapshot().transportBusy).toBe(true)
      await vi.advanceTimersByTimeAsync(PLAYBACK_LAG_MS - 1)
      expect(playbackSession.getSnapshot()).toMatchObject({ transportBusy: true, playing: true })
      await vi.advanceTimersByTimeAsync(1)
      await pausing
      expect(playbackSession.getSnapshot().playing).toBe(false)
    }
    const calls = mocks.play.mock.calls.length
    setQueue([row('a'), row('b')])

    await playbackSession.onDropped()

    // `onDropped` itself still never interrupts: the drop does not seize playback
    // and does not move the current row.
    expect(queueIds()).toEqual(['a', 'b'])
    expect(mocks.play).toHaveBeenCalledTimes(calls)
    expect(playbackSession.getSnapshot().currentItemId).toBe('a')

    // But the append IS a future-tail mutation, and since ARCH Step 2 (OQ1 (a))
    // those apply live. Draining the coalescing window is what separates the two
    // claims — without it this test would keep asserting "no play ever" and would
    // be passing by timing accident rather than by design.
    // (`unavailable` so the reissue's own confirmation read cannot fold the session
    // into `idle` and erase the state under assertion.)
    mocks.readLivePlayback.mockResolvedValue({ state: 'unavailable' })
    await vi.advanceTimersByTimeAsync(300 + PLAYBACK_LAG_MS)
    await vi.advanceTimersByTimeAsync(PLAYBACK_LAG_MS)
    if (mode === 'playing') {
      // A reissue of the sounding track skips rung 1's read-back (OPS 2A, 2026-10-09).
      expect(mocks.play).toHaveBeenLastCalledWith({
        kind: 'uris',
        uris: ['provider:track:track-a', 'provider:track:track-b'],
      }, { confirmRemote: false })
    }
    else {
      // Paused stays silent — the reissue is deferred to the next resume.
      expect(mocks.play).toHaveBeenCalledTimes(calls)
    }
  })

  it('appends without interrupting while external playback is sounding (BUG-29)', async () => {
    mocks.readLivePlayback.mockResolvedValue(liveTrack('SPOT-EXTERNAL'))
    await playbackSession.syncFromLive()
    expect(playbackSession.getSnapshot()).toMatchObject({ currentItemId: null, external: expect.objectContaining({ spotifyTrackId: 'SPOT-EXTERNAL' }) })

    setQueue([row('a')])
    await playbackSession.onDropped()

    expect(mocks.play).not.toHaveBeenCalled()
    expect(playbackSession.getSnapshot().currentItemId).toBeNull()
    expect(playbackSession.getSnapshot().external?.spotifyTrackId).toBe('SPOT-EXTERNAL')
  })
})

// OPS-project-stabilization Step 2A, 2026-10-09: the bar waited for `currentItemId`,
// written only after `play()` returned, so a cold-start ▶ showed nothing for the
// whole rung-2 bootstrap. `pendingItemId` answers the press; every exit must clear it.
describe('pendingItemId — a ▶ is answered before it sounds', () => {
  it('names the pressed row while play is in flight, then hands over to currentItemId', async () => {
    setQueue([row('a'), row('b'), row('c')])

    const pending = playbackSession.playAt('b')
    await flushPlaybackStart()
    expect(playbackSession.getSnapshot()).toMatchObject({ busy: true, pendingItemId: 'b', currentItemId: null })

    await finishPlayback(pending)
    expect(playbackSession.getSnapshot()).toMatchObject({ busy: false, pendingItemId: null, currentItemId: 'b' })
  })

  it('clears on a failed play, leaving nothing claimed', async () => {
    nextPlayOutcome = FAILURE
    setQueue([row('a'), row('b')])

    const pending = playbackSession.playAt('b')
    await flushPlaybackStart()
    expect(playbackSession.getSnapshot().pendingItemId).toBe('b')
    await finishPlayback(pending)
    expect(playbackSession.getSnapshot()).toMatchObject({ busy: false, pendingItemId: null, currentItemId: null })
  })

  it('clears when the resolve throws', async () => {
    setQueue([row('a'), row('b')])
    mocks.resolveTail.mockRejectedValueOnce(new Error('resolve blew up'))

    await expect(playbackSession.playAt('b')).rejects.toThrow('resolve blew up')
    expect(playbackSession.getSnapshot()).toMatchObject({ busy: false, pendingItemId: null })
  })

  it('moves to the row that will actually start when the pressed one cannot resolve', async () => {
    setQueue([row('a'), row('b'), row('c')])
    mocks.resolveTail.mockImplementationOnce(async (rows: Array<{ itemId: string, trackId: string }>) => ({
      resolved: rows.slice(1).map(r => ({ itemId: r.itemId, trackId: r.trackId, uri: `spotify:track:${r.trackId}` })),
      failed: rows.slice(0, 1),
    }))

    const pending = playbackSession.playAt('a')
    await flushPlaybackStart()
    expect(playbackSession.getSnapshot().pendingItemId).toBe('b')
    await finishPlayback(pending)
    expect(playbackSession.getSnapshot()).toMatchObject({ pendingItemId: null, currentItemId: 'b' })
  })
})

describe('pendingLabel and transport while a ▶ is starting (OPS 2A review, 2026-10-09)', () => {
  it('an album ▶ names its title before the queue replace returns, then hands over and clears', async () => {
    setQueue([row('a')])
    albumTracks = { 'alb-1': ['t1', 't2'] }

    const pending = playbackSession.replaceQueueAndPlay({ kind: 'album', albumId: 'alb-1', title: 'Popstar' })
    await flushPlaybackStart()
    expect(playbackSession.getSnapshot()).toMatchObject({ busy: true, pendingLabel: 'Popstar' })

    await settleAll()
    await pending
    expect(playbackSession.getSnapshot()).toMatchObject({ busy: false, pendingLabel: null, pendingItemId: null })
    expect(playbackSession.currentRow()?.trackId).toBe('t1')
  })

  it('clears the label when the replace fails', async () => {
    setQueue([row('a')])
    mocks.replacePlaybackQueue.mockRejectedValueOnce(new Error('503'))

    const pending = playbackSession.replaceQueueAndPlay({ kind: 'album', albumId: 'alb-1', title: 'Popstar' })
    await settleAll()
    await pending
    expect(playbackSession.getSnapshot()).toMatchObject({ busy: false, pendingLabel: null })
  })

  it('refuses ⏯ and ⏭ while a press is starting — they would aim at the old track', async () => {
    setQueue([row('a'), row('b'), row('c')])
    await startAt('a')
    const playsBefore = mocks.play.mock.calls.length
    const commandsBefore = mocks.sendPlayerCommand.mock.calls.length

    const pending = playbackSession.playAt('c')
    await flushPlaybackStart()
    expect(playbackSession.getSnapshot().pendingItemId).toBe('c')
    await playbackSession.togglePlay()
    await playbackSession.next()
    await playbackSession.previous()
    await finishPlayback(pending)

    expect(mocks.sendPlayerCommand.mock.calls.length).toBe(commandsBefore)
    expect(mocks.play.mock.calls.length).toBe(playsBefore + 1)
    expect(playbackSession.getSnapshot().currentItemId).toBe('c')
  })

  it('refuses transport on the label alone, before the queue replace has returned', async () => {
    setQueue([row('a'), row('b')])
    await startAt('a')
    const playsBefore = mocks.play.mock.calls.length
    const commandsBefore = mocks.sendPlayerCommand.mock.calls.length
    albumTracks = { 'alb-1': ['t1'] }

    const pending = playbackSession.replaceQueueAndPlay({ kind: 'album', albumId: 'alb-1', title: 'Popstar' })
    await flushPlaybackStart()
    expect(playbackSession.getSnapshot()).toMatchObject({ pendingLabel: 'Popstar', pendingItemId: null })
    await playbackSession.next()
    await playbackSession.togglePlay()
    await settleAll()
    await pending

    expect(mocks.sendPlayerCommand.mock.calls.length).toBe(commandsBefore)
    expect(mocks.play.mock.calls.length).toBe(playsBefore + 1)
  })

  it('⏮ skips the read-back — the device was just playing', async () => {
    setQueue([row('a'), row('b')])
    await startAt('b')
    const going = playbackSession.previous()
    await settleAll()
    await going
    expect(mocks.play.mock.lastCall?.[1]).toEqual({ confirmRemote: false })
    expect(playbackSession.getSnapshot().currentItemId).toBe('a')
  })

  it('⏮ on the first row goes back to the start of its song', async () => {
    setQueue([row('a'), row('b')])
    await startAt('a')
    await vi.advanceTimersByTimeAsync(30_000)
    mocks.play.mockClear()
    mocks.cachedUri.mockImplementation((t: string) => (t === 'track-a' ? 'spotify:track:SPOT-A' : null))
    mocks.readLivePlayback.mockImplementation(async () => ({ ...liveTrack('SPOT-A'), progressMs: 0, readAtMs: performance.now() }))

    const going = playbackSession.previous()
    await settleAll()
    await going

    expect(mocks.sendPlayerCommand.mock.calls).toEqual([[{ kind: 'seek', positionMs: 0 }]])
    expect(mocks.play).not.toHaveBeenCalled()
    expect(playbackSession.getSnapshot()).toMatchObject({ currentItemId: 'a', playing: true, anchor: { ms: 0 } })
  })

  it('a mirror on the first row asks the owner for ⏮ and seeks nothing itself', async () => {
    setQueue([row('a'), row('b')])
    await startAt('a')
    setOwnership({ isOwner: false, ownerTabId: 'owner-tab', ownerPresent: true })
    mocks.ownershipPost.mockClear()

    await playbackSession.previous()

    expect(mocks.ownershipPost).toHaveBeenCalledWith({ type: 'command', cmd: { kind: 'previous' } })
    expect(mocks.sendPlayerCommand).not.toHaveBeenCalled()
  })

  it('a fresh press keeps the read-back; a natural advance skips it', async () => {
    setQueue([row('a'), row('b')])
    await startAt('a')
    expect(mocks.play.mock.lastCall).toHaveLength(1)

    const completing = playbackSession.onCompleted()
    await settleAll()
    await completing
    expect(mocks.play.mock.lastCall?.[1]).toEqual({ confirmRemote: false })
  })
})

describe('다시 시도 belongs to a song that did not start', () => {
  it('names the row that failed, not the one playing before it', async () => {
    setQueue([row('a'), row('b')])
    await startAt('a')
    nextPlayOutcome = FAILURE

    await startAt('b')

    expect(playbackSession.getSnapshot()).toMatchObject({ currentItemId: 'a', notice: { tone: 'error', retryItemId: 'b' } })
  })

  it.each([
    ['⏸', () => playbackSession.togglePlay()],
    ['seek', () => playbackSession.seekTo(1_000)],
    ['⏭', () => playbackSession.next()],
  ])('a failed %s names none', async (_, press) => {
    setQueue([row('a'), row('b')])
    await startAt('a')
    nextPlayOutcome = FAILURE
    mocks.sendPlayerCommand.mockResolvedValue({ ok: false, reason: 'transient' })

    const pending = press()
    await settleAll()
    await pending

    const { notice } = playbackSession.getSnapshot()
    expect(notice?.tone).toBe('error')
    expect(notice?.retryItemId).toBeUndefined()
  })
})

describe('queue-preserving transitions', () => {
  it('preserves every row and surfaces the shipped sentence when play fails', async () => {
    nextPlayOutcome = FAILURE
    setQueue([row('a'), row('b'), row('c')])

    const pending = playbackSession.playAt('b')
    await flushPlaybackStart()
    expect(queueIds()).toEqual(['a', 'b', 'c'])
    expect(playbackSession.getSnapshot().busy).toBe(true)
    await vi.advanceTimersByTimeAsync(PLAYBACK_LAG_MS - 1)
    expect(playbackSession.getSnapshot().notice).toBeNull()

    await vi.advanceTimersByTimeAsync(1)
    await pending
    expect(queueIds()).toEqual(['a', 'b', 'c'])
    expect(playbackSession.getSnapshot().notice).toEqual({
      tone: 'error',
      reason: 'transient',
      retryItemId: 'b',
      message: FAILURE.message,
    })
  })

  it('deletes a completed row and advances to the row that takes its position', async () => {
    setQueue([row('a'), row('b'), row('c')])
    await startAt('a')

    const completing = playbackSession.onCompleted()
    await flushPlaybackStart()

    expect(mocks.deleteBucketItem).toHaveBeenCalledWith('playback-bucket', 'a')
    expect(queueIds()).toEqual(['b', 'c'])
    expect(playbackSession.getSnapshot()).toMatchObject({ busy: true, currentItemId: 'a' })
    await vi.advanceTimersByTimeAsync(PLAYBACK_LAG_MS - 1)
    expect(playbackSession.getSnapshot().currentItemId).toBe('a')

    await vi.advanceTimersByTimeAsync(1)
    await completing
    expect(playbackSession.getSnapshot()).toMatchObject({ busy: false, currentItemId: 'b', playing: true })
  })

  it('removing the current row advances from its old position', async () => {
    setQueue([row('a'), row('b'), row('c')])
    await startAt('b')

    const removing = playbackSession.onRemoved('b')
    await flushPlaybackStart()

    expect(queueIds()).toEqual(['a', 'c'])
    expect(mocks.play).toHaveBeenLastCalledWith({ kind: 'uris', uris: ['provider:track:track-c'] })
    expect(playbackSession.getSnapshot()).toMatchObject({ busy: true, currentItemId: 'b' })
    await vi.advanceTimersByTimeAsync(PLAYBACK_LAG_MS - 1)
    expect(playbackSession.getSnapshot().currentItemId).toBe('b')

    await vi.advanceTimersByTimeAsync(1)
    await removing
    expect(playbackSession.getSnapshot()).toMatchObject({ busy: false, currentItemId: 'c', playing: true })
  })

  describe('nothing follows the song that is left', () => {
    const leave: Array<[string, string[], () => Promise<void>]> = [
      ['⏭ on the last row', ['a', 'b'], () => playbackSession.next()],
      ['removing the only row', ['b'], () => playbackSession.onRemoved('b')],
      ['removing the last of several', ['a', 'b'], () => playbackSession.onRemoved('b')],
    ]

    it.each(leave)('%s sends one pause, then clears the player', async (_, ids, act) => {
      setQueue(ids.map(row))
      await startAt('b')

      const acting = act()
      await vi.advanceTimersByTimeAsync(PLAYBACK_LAG_MS - 1)
      const during = playbackSession.getSnapshot()
      expect(during.playing && (during.currentItemId ?? during.external?.title)).toBeTruthy()
      await vi.advanceTimersByTimeAsync(1)
      await acting

      expect(mocks.sendPlayerCommand.mock.calls).toEqual([[{ kind: 'pause' }]])
      expect(playbackSession.getSnapshot()).toMatchObject({ currentItemId: null, external: null, playing: false })
    })

    it.each(leave)('%s keeps the song and its controls when the pause fails', async (_, ids, act) => {
      mocks.cachedUri.mockImplementation((trackId: string) => `spotify:track:${trackId}`)
      setQueue(ids.map(row))
      await startAt('b')
      mocks.sendPlayerCommand.mockResolvedValue({ ok: false, reason: 'transient' })

      await act()

      const after = playbackSession.getSnapshot()
      expect(after).toMatchObject({ playing: true, notice: { reason: 'transient' } })
      expect(playbackSession.currentRow()?.title ?? after.external?.title).toBe('Title b')
      expect(playbackSession.currentSpotifyTrackId()).toBe('track-b')
      // ⏯ still reaches Spotify.
      mocks.sendPlayerCommand.mockClear()
      mocks.sendPlayerCommand.mockResolvedValue({ ok: true })
      await playbackSession.togglePlay()
      expect(mocks.sendPlayerCommand).toHaveBeenCalledWith({ kind: 'pause' })
    })

    it('sends nothing when the song was already paused', async () => {
      setQueue([row('a')])
      await startAt('a')
      await finishPlayback(playbackSession.togglePlay())
      mocks.sendPlayerCommand.mockClear()

      await playbackSession.next()

      expect(mocks.sendPlayerCommand).not.toHaveBeenCalled()
      expect(playbackSession.getSnapshot().currentItemId).toBeNull()
    })

    it('a mirror asks the owner to stop instead of sending its own pause', async () => {
      setQueue([row('a')])
      await startAt('a')
      setOwnership({ isOwner: false, ownerTabId: 'other-tab', ownerPresent: true })
      mocks.ownershipPost.mockClear()

      await playbackSession.onRemoved('a')

      expect(mocks.sendPlayerCommand).not.toHaveBeenCalled()
      expect(mocks.ownershipPost).toHaveBeenCalledWith({ type: 'command', cmd: { kind: 'toggle-play' } })
    })
  })

  it('play-from-n sends the whole tail and keeps the pre-ack state intermediate', async () => {
    setQueue([row('a'), row('b'), row('c'), row('d')])

    const pending = playbackSession.playAt('b')
    await flushPlaybackStart()

    expect(mocks.play).toHaveBeenCalledWith({
      kind: 'uris',
      uris: [
        'provider:track:track-b',
        'provider:track:track-c',
        'provider:track:track-d',
      ],
    })
    expect(playbackSession.getSnapshot()).toMatchObject({ busy: true, currentItemId: null })
    await finishPlayback(pending)
    expect(playbackSession.getSnapshot().currentItemId).toBe('b')
  })
})

// ── adopting playback we did not start ───────────────────────────────────────
// The shipped Step 6 session could only ever describe playback it had started
// itself, so an album played from anywhere else was invisible here and the
// transport beside it was dead. These cover the fix.
describe('external playback adoption', () => {
  it('matches live playback to a queue row when the track is ours', async () => {
    setQueue([row('a'), row('b')])
    // `cachedUri` is what the matcher consults — mirror how uris.ts would have it.
    mocks.cachedUri.mockImplementation((t: string) => (t === 'track-b' ? 'spotify:track:SPOT-B' : null))
    mocks.readLivePlayback.mockResolvedValue(liveTrack('SPOT-B'))

    await playbackSession.syncFromLive()

    const state = playbackSession.getSnapshot()
    expect(state.currentItemId).toBe('b')
    expect(state.external).toBeNull()
    expect(state.playing).toBe(true)
    // Anchored on the READ instant, not "now" — otherwise the progress line drifts
    // by however long the request took.
    expect(state.anchor).toEqual({ ms: 42_000, wallMs: 1_000 })
  })

  it('reports playback outside the queue instead of going blind', async () => {
    setQueue([row('a')])
    mocks.cachedUri.mockReturnValue('spotify:track:SOMETHING-ELSE')
    mocks.readLivePlayback.mockResolvedValue(liveTrack('SPOT-UNKNOWN'))

    await playbackSession.syncFromLive()

    const state = playbackSession.getSnapshot()
    expect(state.currentItemId).toBeNull()
    expect(state.external).toEqual({
      title: 'Paranoid Android',
      artist: 'Radiohead',
      albumCoverUrl: null,
      spotifyTrackId: 'SPOT-UNKNOWN',
      spotifyAlbumId: null,
      deviceName: '거실 스피커',
    })
    expect(state.playing).toBe(true)
  })

  it('carries the Spotify album id through so 앨범 정보 works for playback outside the queue', async () => {
    setQueue([])
    mocks.readLivePlayback.mockResolvedValue({ ...liveTrack('SPOT-UNKNOWN'), albumSpotifyId: 'ALBUM-XYZ' })

    await playbackSession.syncFromLive()

    expect(playbackSession.getSnapshot().external?.spotifyAlbumId).toBe('ALBUM-XYZ')
  })

  it('adopts a track PAUSED elsewhere rather than folding it into idle', async () => {
    setQueue([])
    mocks.readLivePlayback.mockResolvedValue(liveTrack('SPOT-X', 'paused'))

    await playbackSession.syncFromLive()

    const state = playbackSession.getSnapshot()
    expect(state.external?.title).toBe('Paranoid Android')
    expect(state.playing).toBe(false)
  })

  it('controls external playback — the bug the owner reported', async () => {
    setQueue([])
    mocks.readLivePlayback.mockResolvedValue(liveTrack('SPOT-X'))
    await playbackSession.syncFromLive()
    expect(playbackSession.getSnapshot().playing).toBe(true)

    const pausing = playbackSession.togglePlay()
    // 204 is acceptance, not application: mid-flight nothing has changed yet.
    await vi.advanceTimersByTimeAsync(PLAYBACK_LAG_MS - 1)
    expect(playbackSession.getSnapshot().playing).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    await pausing

    expect(mocks.sendPlayerCommand).toHaveBeenCalledWith({ kind: 'pause' })
    expect(playbackSession.getSnapshot().playing).toBe(false)
  })

  it.each(['next', 'previous'] as const)('%s sends a raw transport command during external playback instead of no-oping (BUG-27)', async (kind) => {
    setQueue([])
    mocks.readLivePlayback.mockResolvedValue(liveTrack('SPOT-X'))
    await playbackSession.syncFromLive()
    expect(playbackSession.getSnapshot()).toMatchObject({ currentItemId: null, external: expect.objectContaining({ spotifyTrackId: 'SPOT-X' }) })

    const pending = kind === 'next' ? playbackSession.next() : playbackSession.previous()
    await vi.advanceTimersByTimeAsync(PLAYBACK_LAG_MS)
    await pending

    expect(mocks.sendPlayerCommand).toHaveBeenCalledWith({ kind })
    expect(playbackSession.getSnapshot().busy).toBe(false)
  })

  // The card and the heart read `external` first, so it has to go with the same
  // write that names the row, not at whatever read comes next.
  it('a queue row played over outside playback replaces it at once', async () => {
    // Earlier tests leave delayed re-reads on the fake clock, and reads are counted here.
    vi.clearAllTimers()
    setQueue([row('a')])
    mocks.cachedUri.mockImplementation((t: string) => `spotify:track:${t}`)
    // Read "now": an older stamp looks like a track already over and starts an end check.
    mocks.readLivePlayback.mockResolvedValue({ ...liveTrack('SPOT-PHONE'), readAtMs: performance.now() })
    await playbackSession.syncFromLive()
    expect(playbackSession.getSnapshot().external?.spotifyTrackId).toBe('SPOT-PHONE')

    // Production ordering: `play` dispatches the event before it resolves, and that
    // event's read answers late, still naming the track from before the press.
    mocks.readLivePlayback.mockClear()
    mocks.readLivePlayback.mockImplementation(() => new Promise(resolve => window.setTimeout(() => resolve(liveTrack('SPOT-PHONE')), PLAYBACK_LAG_MS)))
    mocks.play.mockImplementationOnce(() => new Promise(resolve => window.setTimeout(() => {
      window.dispatchEvent(new CustomEvent(MYBLOG_PLAYBACK_CHANGED))
      resolve(OK)
    }, PLAYBACK_LAG_MS)))

    await finishPlayback(playbackSession.playAt('a'))

    expect(playbackSession.getSnapshot()).toMatchObject({ currentItemId: 'a', external: null })
    expect(playbackSession.currentSpotifyTrackId()).toBe('track-a')

    await vi.advanceTimersByTimeAsync(PLAYBACK_LAG_MS)
    expect(mocks.readLivePlayback).toHaveBeenCalledOnce()
    expect(playbackSession.getSnapshot()).toMatchObject({ currentItemId: 'a', external: null })
  })

  it('keeps the current track when the read is unavailable (transient, not silence)', async () => {
    setQueue([])
    mocks.readLivePlayback.mockResolvedValue(liveTrack('SPOT-X'))
    await playbackSession.syncFromLive()

    mocks.readLivePlayback.mockResolvedValue({ state: 'unavailable' })
    await playbackSession.syncFromLive()

    expect(playbackSession.getSnapshot().external?.spotifyTrackId).toBe('SPOT-X')
    expect(playbackSession.getSnapshot().playing).toBe(true)
  })
})

// ARCH-entity-interaction-domain-audit Step 3c — the reverse lookup a consumer
// (the lyrics viewer) uses to confirm the session's anchor is for the SAME
// track before trusting it.
describe('currentSpotifyTrackId', () => {
  it('returns null when nothing is playing', () => {
    setQueue([])
    expect(playbackSession.currentSpotifyTrackId()).toBeNull()
  })

  it('reads straight off `external` when playback matched no queue row', async () => {
    setQueue([])
    mocks.cachedUri.mockReturnValue(null)
    mocks.readLivePlayback.mockResolvedValue(liveTrack('SPOT-UNKNOWN'))
    await playbackSession.syncFromLive()

    expect(playbackSession.currentSpotifyTrackId()).toBe('SPOT-UNKNOWN')
  })

  it('reverse-looks-up a queue-matched row through the SAME cache rowForSpotifyTrack used forward', async () => {
    setQueue([row('a'), row('b')])
    mocks.cachedUri.mockImplementation((t: string) => (t === 'track-b' ? 'spotify:track:SPOT-B' : null))
    mocks.readLivePlayback.mockResolvedValue(liveTrack('SPOT-B'))
    await playbackSession.syncFromLive()
    expect(playbackSession.getSnapshot().currentItemId).toBe('b') // matched, not external

    expect(playbackSession.currentSpotifyTrackId()).toBe('SPOT-B')
  })

  it('is null, not a request, when the matched row\'s URI is not cached yet', async () => {
    setQueue([row('a')])
    // Matches via a DIFFERENT mechanism than the URI cache (readLivePlayback's
    // own trackId), so the row can be "current" while its cache entry is cold —
    // exactly the case `cachedUri` (never `resolveUri`) is built to just miss.
    mocks.cachedUri.mockImplementation((t: string) => (t === 'track-a' ? 'spotify:track:SPOT-A' : null))
    mocks.readLivePlayback.mockResolvedValue(liveTrack('SPOT-A'))
    await playbackSession.syncFromLive()
    expect(playbackSession.getSnapshot().currentItemId).toBe('a')

    mocks.cachedUri.mockReturnValue(undefined) // cache evicted/never warmed
    expect(playbackSession.currentSpotifyTrackId()).toBeNull()
  })
})

// Playback Step 8 preflight audit — the RFC's own Step 6b decisions log left this
// open ("our own transport races its own adoption... owner decision pending"):
// `MYBLOG_PLAYBACK_CHANGED` fires the instant a command is ACKNOWLEDGED, and the
// `adoptLive()` read it triggers can land inside Spotify's ack→apply window with
// the PREVIOUS state — overwriting a fresher local write with a staler one.
describe('self-triggered adoption cannot overwrite a newer local write', () => {
  it('discards a stale adoptLive() read that resolves after a newer togglePlay()', async () => {
    setQueue([row('a')])
    mocks.cachedUri.mockImplementation((t: string) => (t === 'track-a' ? 'spotify:track:SPOT-A' : null))
    await startAt('a')
    expect(playbackSession.getSnapshot().playing).toBe(true)

    // A read that will not resolve until this test says so — modelling exactly the
    // window where our own command has already been acted on locally but the read
    // it triggered is still in flight.
    let resolveRead!: (v: unknown) => void
    mocks.readLivePlayback.mockReturnValue(new Promise((resolve) => {
      resolveRead = resolve
    }))
    const staleAdoption = playbackSession.syncFromLive()

    // A NEWER authoritative local write lands while that read is still pending.
    const pausing = playbackSession.togglePlay()
    await finishPlayback(pausing)
    expect(playbackSession.getSnapshot().playing).toBe(false)

    // NOW the stale read resolves, reporting the track as still playing — exactly
    // the RFC's recorded bug ("pause it and it snaps back to Ⅱ").
    resolveRead({ state: 'playing', trackId: 'SPOT-A', progressMs: 1000, readAtMs: 1000, durationMs: 180_000, track: 't', artist: 'a', artists: [], album: null, albumSpotifyId: null, albumCoverUrl: null, deviceName: null, shuffle: null, repeat: null, volumePercent: null, contextUri: null, contextType: null })
    await staleAdoption

    expect(playbackSession.getSnapshot().playing).toBe(false)
  })
})

// A track finishing naturally (rung 1: no push signal exists — see the
// `scheduleBoundaryCheck` boundary-check in session.ts; rung 2: the SDK's
// `player_state_changed`) both funnel into the SAME re-adoption `adoptLive()`
// already runs on any trigger. This pins the piece that actually removes the
// finished row — `onCompleted()` alone was never called from anywhere shipped.
describe('a confirmed track change away from the current row completes it', () => {
  it('deletes the finished row once its own elapsed position actually reached the end, and adopts whatever is live now, without replaying it', async () => {
    setQueue([row('a'), row('b')])
    mocks.cachedUri.mockImplementation((t: string) =>
      t === 'track-a' ? 'spotify:track:SPOT-A' : t === 'track-b' ? 'spotify:track:SPOT-B' : null)
    await startAt('a')
    const playCallsBeforeAdoption = mocks.play.mock.calls.length

    // 'a' (180s, from `row()`'s durationSec) genuinely played to the end before
    // Spotify moved on — no command of ours caused it.
    await vi.advanceTimersByTimeAsync(179_000)
    mocks.readLivePlayback.mockResolvedValue({
      state: 'playing',
      trackId: 'SPOT-B',
      progressMs: 500,
      readAtMs: 2_000,
      durationMs: 180_000,
      track: 'Title b',
      artist: 'Artist b',
      artists: [],
      album: null,
      albumSpotifyId: null,
      albumCoverUrl: null,
      deviceName: null,
      shuffle: null,
      repeat: null,
      volumePercent: null,
      contextUri: null,
      contextType: null,
    })

    await playbackSession.syncFromLive()

    expect(mocks.deleteBucketItem).toHaveBeenCalledWith('playback-bucket', 'a')
    expect(queueIds()).toEqual(['b'])
    expect(playbackSession.getSnapshot().currentItemId).toBe('b')
    // Spotify was ALREADY playing 'b' — re-issuing play() would be a redundant,
    // audible restart of a track that is already correctly playing.
    expect(mocks.play.mock.calls.length).toBe(playCallsBeforeAdoption)
  })

  // BUG-26(b): the row above pins the correct case (genuine completion). This pins
  // the one the shipped fix was over-broad on: a URI mismatch that happens WITHOUT
  // the previous row having actually reached its end — e.g. a phone/native-client
  // skip mid-song. That is not "completion", and the shipped `adoptLive()` deleted
  // the row anyway on URI mismatch alone, silently and with no Undo.
  it('does NOT delete the previous row when the live track changes far from its own completion (BUG-26b)', async () => {
    setQueue([row('a'), row('b')])
    mocks.cachedUri.mockImplementation((t: string) =>
      t === 'track-a' ? 'spotify:track:SPOT-A' : t === 'track-b' ? 'spotify:track:SPOT-B' : null)
    await startAt('a')

    // Barely any time has passed — 'a' (180s) is nowhere near its end when the
    // live track jumps to 'b', e.g. skipped from a phone.
    mocks.readLivePlayback.mockResolvedValue({
      state: 'playing',
      trackId: 'SPOT-B',
      progressMs: 500,
      readAtMs: 2_000,
      durationMs: 180_000,
      track: 'Title b',
      artist: 'Artist b',
      artists: [],
      album: null,
      albumSpotifyId: null,
      albumCoverUrl: null,
      deviceName: null,
      shuffle: null,
      repeat: null,
      volumePercent: null,
      contextUri: null,
      contextType: null,
    })

    await playbackSession.syncFromLive()

    expect(mocks.deleteBucketItem).not.toHaveBeenCalled()
    expect(queueIds()).toEqual(['a', 'b'])
    // The panel still honestly reports whatever is now live.
    expect(playbackSession.getSnapshot().currentItemId).toBe('b')
  })

  // BUG-26(a): the queue intentionally allows duplicate tracks (D8). With no prior
  // anchor to disambiguate, the live-track matcher falls back to a first-match
  // guess — the SECOND occurrence may actually be the one playing. Because that
  // guess is only ever a display best-effort, it must not later be deleted as if
  // it were a confirmed completion — that would destroy a never-played row while
  // the one that actually played lingers, uncounted, in the queue.
  it('does NOT delete an ambiguously-matched duplicate-track row on the next live-track change', async () => {
    setQueue([row('a1'), row('b'), row('a2')])
    mocks.cachedUri.mockImplementation((t: string) =>
      (t === 'track-a1' || t === 'track-a2') ? 'spotify:track:SPOT-A' : t === 'track-b' ? 'spotify:track:SPOT-B' : null)

    // Fresh mount: nothing in this tab has a prior anchor, and Spotify is already
    // mid-playback of SPOT-A — could be either 'a1' or 'a2', no signal says which.
    mocks.readLivePlayback.mockResolvedValue({
      state: 'playing',
      trackId: 'SPOT-A',
      progressMs: 42_000,
      readAtMs: 1_000,
      durationMs: 180_000,
      track: 'Title a',
      artist: 'Artist a',
      artists: [],
      album: null,
      albumSpotifyId: null,
      albumCoverUrl: null,
      deviceName: null,
      shuffle: null,
      repeat: null,
      volumePercent: null,
      contextUri: null,
      contextType: null,
    })
    await playbackSession.syncFromLive()
    expect(playbackSession.getSnapshot().currentItemId).toBe('a1') // best-effort guess, not a claim of certainty

    // Even letting a full track's worth of time pass, a change to a genuinely
    // different track must not delete the guessed row.
    await vi.advanceTimersByTimeAsync(179_000)
    mocks.readLivePlayback.mockResolvedValue(liveTrack('SPOT-B'))
    await playbackSession.syncFromLive()

    expect(mocks.deleteBucketItem).not.toHaveBeenCalled()
    expect(queueIds()).toEqual(['a1', 'b', 'a2'])
    expect(playbackSession.getSnapshot().currentItemId).toBe('b')
  })

  // BUG-26(a): once a row IS anchored (certain, via `playAt`/`playFrom`), a read
  // confirming the SAME track is still live must not re-derive via first-match and
  // flap back to the other duplicate occurrence.
  it('keeps a certainly-anchored duplicate-track row anchored across repeated live reads instead of flapping to the other occurrence', async () => {
    setQueue([row('a1'), row('a2')])
    mocks.cachedUri.mockImplementation((t: string) =>
      (t === 'track-a1' || t === 'track-a2') ? 'spotify:track:SPOT-A' : null)
    await startAt('a2')
    expect(playbackSession.getSnapshot().currentItemId).toBe('a2')

    mocks.readLivePlayback.mockResolvedValue(liveTrack('SPOT-A'))
    await playbackSession.syncFromLive()

    expect(playbackSession.getSnapshot().currentItemId).toBe('a2')
    expect(mocks.deleteBucketItem).not.toHaveBeenCalled()
  })

  it('does not delete anything when the live track still matches the current row', async () => {
    setQueue([row('a')])
    mocks.cachedUri.mockImplementation((t: string) => (t === 'track-a' ? 'spotify:track:SPOT-A' : null))
    await startAt('a')

    mocks.readLivePlayback.mockResolvedValue({
      state: 'playing',
      trackId: 'SPOT-A',
      progressMs: 42_000,
      readAtMs: 1_000,
      durationMs: 180_000,
      track: 'Title a',
      artist: 'Artist a',
      artists: [],
      album: null,
      albumSpotifyId: null,
      albumCoverUrl: null,
      deviceName: null,
      shuffle: null,
      repeat: null,
      volumePercent: null,
      contextUri: null,
      contextType: null,
    })
    await playbackSession.syncFromLive()

    expect(mocks.deleteBucketItem).not.toHaveBeenCalled()
    expect(queueIds()).toEqual(['a'])
    expect(playbackSession.getSnapshot().currentItemId).toBe('a')
  })
})

// FEAT-playback-bucket-player Step 6b (second half) — ▶ REPLACES the queue.
//
// The owner's finding after using Step 6: playing an album had no relationship to
// the queue, and a track had no ▶ at all. Both because every ▶ in the product went
// straight to `play()`, behind the session's back.
describe('▶ replaces the queue', () => {
  it('makes the album the queue and plays it from the top', async () => {
    setQueue([row('a'), row('b')])
    albumTracks = { 'alb-1': ['t1', 't2', 't3'] }

    const pending = playbackSession.replaceQueueAndPlay({ kind: 'album', albumId: 'alb-1' })
    await settleAll()
    const outcome = await pending

    expect(queueTrackIds()).toEqual(['t1', 't2', 't3'])
    // The WHOLE tail, and only the new rows — `uris` replaces Spotify's context, so
    // a short send would silently drop everything after it.
    expect(mocks.play).toHaveBeenLastCalledWith({
      kind: 'uris',
      uris: ['provider:track:t1', 'provider:track:t2', 'provider:track:t3'],
    })
    expect(playbackSession.getSnapshot()).toMatchObject({ playing: true, busy: false })
    expect(playbackSession.currentRow()?.trackId).toBe('t1')
    // The displaced rows are gone from the server, not just from the screen.
    expect(server.map(item => item.trackId)).toEqual(['t1', 't2', 't3'])
    expect(outcome).toMatchObject({ ok: true, message: '대기열을 이 앨범 3곡으로 바꿨어요' })
    expect(outcome.undo).toBeTypeOf('function')
  })

  // ARCH-playback-queue-atomic-replace: the shape the 2026-10-07 measurement
  // condemned was 1 append + 1 re-read + N deletes per ▶, every one of them a
  // separate chance to be throttled. One ▶ is now one request.
  it('sends exactly one backend request per ▶ — no append, no re-read, no per-row delete', async () => {
    setQueue([row('a'), row('b'), row('c')])
    albumTracks = { 'alb-1': ['t1', 't2'] }

    const pending = playbackSession.replaceQueueAndPlay({ kind: 'album', albumId: 'alb-1' })
    await settleAll()
    await pending

    expect(mocks.replacePlaybackQueue).toHaveBeenCalledOnce()
    expect(mocks.replacePlaybackQueue).toHaveBeenCalledWith('playback-bucket', { albumId: 'alb-1' })
    expect(mocks.expandAlbumTracks).not.toHaveBeenCalled()
    expect(mocks.addBucketPlayback).not.toHaveBeenCalled()
    expect(mocks.deleteBucketItem).not.toHaveBeenCalled()
    expect(mocks.listBuckets).not.toHaveBeenCalled()
  })

  it('plays the URIs the replace answered with, so the tail needs no resolve', async () => {
    setQueue([row('a')])
    albumTracks = { 'alb-1': ['t1', 't2'] }

    const pending = playbackSession.replaceQueueAndPlay({ kind: 'album', albumId: 'alb-1' })
    await settleAll()
    await pending

    // `resolveTail`'s Spotify branch takes a row's `spotifyUri` as-is (uris.test.ts
    // proves it sends nothing). What the session owes it is to pass the payload's
    // URI through, bound to the row it came from.
    expect(mocks.resolveTail).toHaveBeenLastCalledWith([
      { itemId: 'srv-1', trackId: 't1', spotifyUri: 'spotify:track:sp-t1' },
      { itemId: 'srv-2', trackId: 't2', spotifyUri: 'spotify:track:sp-t2' },
    ])
  })

  // Every cache-only reader (row matching, the lyrics viewer) sees a payload row
  // only if something seeded it; the queue's prefetch is that something, and it
  // seeds BEFORE it asks, so the ask finds nothing left to resolve.
  it('seeds the payload URIs before the queue prefetch asks for anything', async () => {
    setQueue([{ ...row('a'), spotifyUri: 'spotify:track:spA' }, row('b')])
    const order: string[] = []
    mocks.rememberSpotifyUri.mockImplementation((trackId: string) => order.push(`seed:${trackId}`))
    mocks.prefetchUris.mockImplementation(async () => {
      order.push('prefetch')
    })

    playbackSession.prefetch()

    expect(mocks.rememberSpotifyUri).toHaveBeenCalledWith('track-a', 'spotify:track:spA')
    expect(order).toEqual(['seed:track-a', 'seed:track-b', 'prefetch'])
  })

  // Every cache-only reader that runs when the store notifies (row matching, the
  // lyrics viewer) must already find the new rows' URIs — seeded BEFORE publish.
  it('seeds the replaced rows\' URIs before the store publishes them', async () => {
    setQueue([row('a')])
    albumTracks = { 'alb-1': ['t1', 't2'] }
    const seededAtPublish: boolean[] = []
    const stop = bucketStore.subscribe(() => {
      if (queueTrackIds()[0] === 't1')
        seededAtPublish.push(mocks.rememberSpotifyUri.mock.calls.some(([trackId, uri]) => trackId === 't2' && uri === 'spotify:track:sp-t2'))
    })

    const pending = playbackSession.replaceQueueAndPlay({ kind: 'album', albumId: 'alb-1' })
    await settleAll()
    await pending
    stop()

    expect(seededAtPublish.length).toBeGreaterThan(0)
    expect(seededAtPublish[0]).toBe(true)
  })

  it('makes a single track the queue and plays it', async () => {
    setQueue([row('a'), row('b')])

    const pending = playbackSession.replaceQueueAndPlay({ kind: 'track', trackId: 't9' })
    await settleAll()
    const outcome = await pending

    expect(mocks.replacePlaybackQueue).toHaveBeenCalledWith('playback-bucket', { trackIds: ['t9'] })
    expect(queueTrackIds()).toEqual(['t9'])
    expect(mocks.play).toHaveBeenLastCalledWith({ kind: 'uris', uris: ['provider:track:t9'] })
    expect(outcome).toMatchObject({ ok: true, message: '대기열을 이 곡으로 바꿨어요' })
  })

  it('plays through the ladder without writing when the user has no Playback Bucket', async () => {
    bucketStore.setTree([{ ...bucket([]), kind: 'general' }])

    const pending = playbackSession.replaceQueueAndPlay({ kind: 'album', albumId: 'alb-1' })
    await settleAll()
    const outcome = await pending

    // Falls back to the intent itself — still the one shipped play path, no queue.
    expect(mocks.play).toHaveBeenLastCalledWith({ kind: 'album', albumId: 'alb-1' })
    expect(mocks.replacePlaybackQueue).not.toHaveBeenCalled()
    expect(outcome).toMatchObject({ ok: true, undo: null })
  })

  it('never publishes a half-replaced queue while the replacement is in flight', async () => {
    setQueue([row('a'), row('b'), row('c')])
    albumTracks = { 'alb-1': ['t1', 't2'] }
    const before = ['track-a', 'track-b', 'track-c']
    const seen: (string | null)[][] = []
    const stop = bucketStore.subscribe(() => seen.push(queueTrackIds()))

    const pending = playbackSession.replaceQueueAndPlay({ kind: 'album', albumId: 'alb-1' })
    await settleAll()
    await pending
    stop()

    // Every state the store ever published is the old queue whole or the new one
    // whole. A mix — old rows surviving next to new ones, the 2026-10-07 *Backwards*
    // bug — must never appear.
    expect(seen.length).toBeGreaterThan(0)
    for (const state of seen)
      expect([before, ['t1', 't2']]).toContainEqual(state)
    expect(queueTrackIds()).toEqual(['t1', 't2'])
  })

  it('serializes overlapping presses so the second replace is not corrupted by the first (BUG-23)', async () => {
    setQueue([row('a')])
    albumTracks = { 'alb-1': ['t1', 't2'] }

    const first = playbackSession.replaceQueueAndPlay({ kind: 'album', albumId: 'alb-1' })
    await flushPlaybackStart()
    const second = playbackSession.replaceQueueAndPlay({ kind: 'track', trackId: 't9' })
    await settleAll()
    await Promise.all([first, second])

    // The second press is what the member actually meant to land on: its queue,
    // and its track as current, regardless of how the first press's play settled.
    expect(queueTrackIds()).toEqual(['t9'])
    expect(playbackSession.currentRow()?.trackId).toBe('t9')
    expect(playbackSession.getSnapshot()).toMatchObject({ playing: true, busy: false })
  })
})

describe('▶ replace — failures preserve', () => {
  it('leaves the queue untouched when the replace request fails', async () => {
    setQueue([row('a'), row('b')])
    mocks.replacePlaybackQueue.mockImplementation(() => afterWriteLag(() => {
      throw new Error('HTTP 503')
    }))

    const pending = playbackSession.replaceQueueAndPlay({ kind: 'album', albumId: 'alb-1' })
    await settleAll()
    const outcome = await pending

    expect(queueTrackIds()).toEqual(['track-a', 'track-b'])
    expect(server.map(item => item.trackId)).toEqual(['track-a', 'track-b'])
    expect(mocks.play).not.toHaveBeenCalled()
    expect(outcome).toMatchObject({ ok: false, message: '대기열을 바꾸지 못했어요', undo: null })
    expect(playbackSession.getSnapshot()).toMatchObject({
      busy: false,
      notice: { tone: 'error', message: '대기열을 바꾸지 못했어요' },
    })
  })

  // The narrow exception the RFC names: the transaction committed, the answer was
  // lost. The client cannot tell that from a failure, so it must not keep showing
  // the old queue as if it were still there.
  it('re-reads the tree when the replace committed but its answer was lost', async () => {
    setQueue([row('a'), row('b')])
    albumTracks = { 'alb-1': ['t1', 't2'] }
    mocks.replacePlaybackQueue.mockImplementation((_bucketId: string, source: { albumId: string }) => afterWriteLag(() => {
      replaceServerQueue(source)
      throw new Error('network error (no response)')
    }))

    const pending = playbackSession.replaceQueueAndPlay({ kind: 'album', albumId: 'alb-1' })
    await settleAll()
    const outcome = await pending

    expect(outcome).toMatchObject({ ok: false, message: '대기열을 바꾸지 못했어요', undo: null })
    expect(mocks.listBuckets).toHaveBeenCalled()
    expect(queueTrackIds()).toEqual(['t1', 't2'])
  })

  // Reviewer finding 1: the client times out (apiFetch, 15 s) while the server is
  // still working, and commits a moment later. A re-read sent at once lands BEFORE
  // the commit and would stamp the old queue fresh; the delayed second read is the
  // one that must bring the screen to the server's truth.
  it('re-reads again after the server-side request must have ended, when the client timed out first', async () => {
    setQueue([row('a'), row('b')])
    albumTracks = { 'alb-1': ['t1', 't2'] }
    mocks.listBuckets.mockImplementation(() => afterWriteLag(() => [bucket(server)]))
    mocks.replacePlaybackQueue.mockImplementation((_bucketId: string, source: { albumId: string }) => {
      window.setTimeout(() => replaceServerQueue(source), 17_000)
      return new Promise((_resolve, reject) => window.setTimeout(() => reject(new Error('timeout')), 15_000))
    })

    const pending = playbackSession.replaceQueueAndPlay({ kind: 'album', albumId: 'alb-1' })
    await vi.advanceTimersByTimeAsync(16_000)
    const outcome = await pending
    expect(outcome).toMatchObject({ ok: false, message: '대기열을 바꾸지 못했어요' })
    // The immediate re-read saw the server before its commit — honestly the old queue.
    expect(queueTrackIds()).toEqual(['track-a', 'track-b'])

    await vi.advanceTimersByTimeAsync(25_000)
    expect(server.map(item => item.trackId)).toEqual(['t1', 't2'])
    expect(queueTrackIds()).toEqual(['t1', 't2'])
  })

  it('leaves the queue untouched when the album has nothing to queue', async () => {
    setQueue([row('a'), row('b')])
    albumTracks = { 'alb-empty': [] }

    const pending = playbackSession.replaceQueueAndPlay({ kind: 'album', albumId: 'alb-empty' })
    await settleAll()
    const outcome = await pending

    expect(queueTrackIds()).toEqual(['track-a', 'track-b'])
    expect(mocks.play).not.toHaveBeenCalled()
    expect(outcome).toMatchObject({ ok: false, message: '이 앨범은 아직 곡 정보가 없어요', undo: null })
  })

  it('keeps the replaced queue and still offers Undo when the play fails', async () => {
    setQueue([row('a')])
    albumTracks = { 'alb-1': ['t1', 't2'] }
    nextPlayOutcome = FAILURE

    const pending = playbackSession.replaceQueueAndPlay({ kind: 'album', albumId: 'alb-1' })
    await settleAll()
    const outcome = await pending

    // The WRITE succeeded and stands; only the play failed. So the member gets the
    // shipped sentence for that failure — and an Undo, because their old queue is
    // gone either way.
    expect(queueTrackIds()).toEqual(['t1', 't2'])
    expect(outcome).toMatchObject({ ok: false, message: FAILURE.message })
    expect(outcome.undo).toBeTypeOf('function')
    expect(playbackSession.getSnapshot().notice).toMatchObject({ tone: 'error', reason: 'transient' })
  })
})

describe('▶ replace — Undo', () => {
  it('restores the displaced queue, in order, in one request, and clears the stale current row', async () => {
    setQueue([row('a'), row('b')])
    albumTracks = { 'alb-1': ['t1', 't2'] }

    const replacing = playbackSession.replaceQueueAndPlay({ kind: 'album', albumId: 'alb-1' })
    await settleAll()
    const outcome = await replacing
    expect(queueTrackIds()).toEqual(['t1', 't2'])

    const undoing = outcome.undo?.()
    await settleAll()
    const undone = await undoing

    expect(mocks.replacePlaybackQueue).toHaveBeenCalledTimes(2)
    expect(mocks.replacePlaybackQueue).toHaveBeenLastCalledWith('playback-bucket', { trackIds: ['track-a', 'track-b'] })
    expect(queueTrackIds()).toEqual(['track-a', 'track-b'])
    expect(server.map(item => item.trackId)).toEqual(['track-a', 'track-b'])
    expect(undone).toMatchObject({ ok: true, message: '이전 대기열로 되돌렸어요' })
    // The restored rows are NEW memberships, so the id the session held addresses a
    // row that no longer exists. It must not keep pointing at it.
    expect(playbackSession.getSnapshot().currentItemId).toBeNull()
  })

  it('offers no Undo when there was no queue to displace', async () => {
    setQueue([])
    albumTracks = { 'alb-1': ['t1'] }

    const pending = playbackSession.replaceQueueAndPlay({ kind: 'album', albumId: 'alb-1' })
    await settleAll()
    const outcome = await pending

    expect(outcome).toMatchObject({ ok: true, undo: null })
    expect(queueTrackIds()).toEqual(['t1'])
  })

  // RFC §"When Undo is offered": the endpoint takes at most 200 `track_ids`, so a
  // longer displaced queue cannot be restored in one call. Offering an Undo that
  // can only fail would be worse than offering none.
  it.each([
    [200, true],
    [201, false],
  ])('offers Undo for a %i-track displaced queue: %s', async (size, offered) => {
    setQueue(Array.from({ length: size }, (_, i) => row(`r${i}`)))
    albumTracks = { 'alb-1': ['t1'] }

    const pending = playbackSession.replaceQueueAndPlay({ kind: 'album', albumId: 'alb-1' })
    await settleAll()
    const outcome = await pending

    expect(outcome.ok).toBe(true)
    expect(outcome.undo !== null).toBe(offered)
  })

  // Defensive: the endpoint answers an empty `items` only when it queued nothing and
  // left the queue alone. An Undo that restored nothing must not claim it did.
  // Reviewer finding 2. The real server commits in arrival order; the ANSWERS can
  // come back in either. Unserialized, an Undo answered after a newer ▶ committed
  // would publish rows the server had already deleted.
  it('runs an Undo and a following ▶ one after the other, so the screen ends where the server does', async () => {
    setQueue([row('a'), row('b')])
    albumTracks = { 'alb-1': ['t1'], 'alb-2': ['t7', 't8'] }
    const replacing = playbackSession.replaceQueueAndPlay({ kind: 'album', albumId: 'alb-1' })
    await settleAll()
    const outcome = await replacing

    // Commit at arrival, answer later — and the Undo's answer is the slow one.
    mocks.replacePlaybackQueue.mockImplementation((_bucketId: string, source: { albumId: string } | { trackIds: string[] }) => {
      const answer = replaceServerQueue(source)
      const lag = 'trackIds' in source ? 1_000 : WRITE_LAG_MS
      return new Promise(resolve => window.setTimeout(() => resolve(answer), lag))
    })
    const undoing = outcome.undo?.()
    const pressing = playbackSession.replaceQueueAndPlay({ kind: 'album', albumId: 'alb-2' })
    await settleAll()
    await Promise.all([undoing, pressing])

    expect(server.map(item => item.trackId)).toEqual(['t7', 't8'])
    expect(queueTrackIds()).toEqual(['t7', 't8'])
  })

  it('reports failure when the restore answers with nothing queued', async () => {
    setQueue([row('a')])
    albumTracks = { 'alb-1': ['t1'] }
    const replacing = playbackSession.replaceQueueAndPlay({ kind: 'album', albumId: 'alb-1' })
    await settleAll()
    const outcome = await replacing

    mocks.replacePlaybackQueue.mockImplementation(() => afterWriteLag(() => ({ items: [], displacedTrackIds: [] })))
    const undoing = outcome.undo?.()
    await settleAll()
    const undone = await undoing

    expect(undone).toMatchObject({ ok: false, message: '이전 대기열을 되돌리지 못했어요' })
    expect(queueTrackIds()).toEqual(['t1'])
  })

  it('reports failure and keeps the replacement when the restore request fails', async () => {
    setQueue([row('a')])
    albumTracks = { 'alb-1': ['t1'] }
    const replacing = playbackSession.replaceQueueAndPlay({ kind: 'album', albumId: 'alb-1' })
    await settleAll()
    const outcome = await replacing

    mocks.replacePlaybackQueue.mockImplementation(() => afterWriteLag(() => {
      throw new Error('HTTP 503')
    }))
    const undoing = outcome.undo?.()
    await settleAll()
    const undone = await undoing

    expect(undone).toMatchObject({ ok: false, message: '이전 대기열을 되돌리지 못했어요' })
    expect(queueTrackIds()).toEqual(['t1'])
  })
})

describe('single-tab ownership', () => {
  it('forwards transport from a remote-rung mirror without executing locally', async () => {
    setQueue([row('a'), row('b')])
    await startAt('a')
    setOwnership({ isOwner: false, ownerTabId: 'owner-tab', ownerPresent: true })
    expect(playbackSession.getSnapshot().ownerRung).toBe('remote')
    mocks.sendPlayerCommand.mockClear()
    mocks.ownershipPost.mockClear()

    await playbackSession.togglePlay()

    expect(mocks.sendPlayerCommand).not.toHaveBeenCalled()
    expect(mocks.ownershipPost).toHaveBeenCalledWith({
      type: 'command',
      cmd: { kind: 'toggle-play' },
    })
  })

  it('forwards seek from a mirror and executes it only in the owner', async () => {
    mocks.readLivePlayback.mockResolvedValueOnce(liveTrack('SPOT-X', 'paused'))
    await playbackSession.syncFromLive()
    setOwnership({ isOwner: false, ownerTabId: 'owner-tab', ownerPresent: true })
    mocks.sendPlayerCommand.mockClear()
    mocks.ownershipPost.mockClear()

    await playbackSession.seekTo(32_100)

    expect(mocks.sendPlayerCommand).not.toHaveBeenCalled()
    expect(mocks.ownershipPost).toHaveBeenCalledWith({
      type: 'command',
      cmd: { kind: 'seek', positionMs: 32_100 },
    })

    setOwnership({ isOwner: true, ownerTabId: 'test-tab', ownerPresent: true })
    receiveOwnership({ type: 'command', from: 'mirror-tab', cmd: { kind: 'seek', positionMs: 47_000 } })
    await vi.advanceTimersByTimeAsync(PLAYBACK_LAG_MS)

    expect(mocks.sendPlayerCommand).toHaveBeenCalledWith({ kind: 'seek', positionMs: 47_000 })
    expect(playbackSession.getSnapshot().anchor?.ms).toBe(47_000)
  })

  it('blocks an in-page mirror until takeover, then MOVES the audio here before taking the lease', async () => {
    nextPlayOutcome = IN_PAGE_OK
    setQueue([row('a'), row('b')])
    await startAt('a')
    setOwnership({ isOwner: false, ownerTabId: 'owner-tab', ownerPresent: true })
    expect(playbackSession.getSnapshot().ownerRung).toBe('in-page')
    mocks.play.mockClear()
    mocks.sendPlayerCommand.mockClear()
    mocks.ownershipPost.mockClear()
    mocks.ensureOwner.mockClear()

    await playbackSession.togglePlay()
    await playbackSession.playAt('b')

    // The invariant is that a mirror never produces sound itself — never that it
    // stays silent. Asking the tab that already holds the SDK device to act is
    // exactly what ownership is for, so the presses are forwarded, not dropped.
    expect(mocks.play).not.toHaveBeenCalled()
    expect(mocks.sendPlayerCommand).not.toHaveBeenCalled()
    expect(mocks.ownershipPost).toHaveBeenCalledWith({ type: 'command', cmd: { kind: 'toggle-play' } })
    expect(mocks.ownershipPost).toHaveBeenCalledWith({ type: 'command', cmd: { kind: 'play-at', itemId: 'b' } })

    mocks.readLivePlayback.mockResolvedValue({ ...liveTrack('SPOT-A'), progressMs: 61_000 })
    mocks.cachedUri.mockImplementation((t: string) => (t === 'track-a' ? 'spotify:track:SPOT-A' : null))
    await playbackSession.takeOver()

    // ARCH-playback-authority-convergence Step 2. The banner that offers this
    // action renders ONLY while the owner holds the in-page device, so this is the
    // common case, not the exotic one: the sound is inside the other TAB and has to
    // come here. A device transfer is what moves it — re-issuing our tail would
    // send a `play` with no `device_id`, which targets the active Connect device,
    // i.e. the very tab being deposed.
    expect(mocks.transferPlayback).toHaveBeenCalledWith('', { raiseInPageFirst: true })
    expect(mocks.play).not.toHaveBeenCalled()
    // And the lease follows the move rather than preceding it.
    expect(mocks.ensureOwner).toHaveBeenCalledOnce()
    expect(playbackSession.getSnapshot().isOwner).toBe(true)
  })

  it('keeps the playhead, and never forwards its restore to the tab being deposed', async () => {
    nextPlayOutcome = IN_PAGE_OK
    setQueue([row('a'), row('b')])
    await startAt('a')
    setOwnership({ isOwner: false, ownerTabId: 'owner-tab', ownerPresent: true })
    mocks.sendPlayerCommand.mockClear()
    mocks.ownershipPost.mockClear()
    mocks.readLivePlayback.mockResolvedValue({ ...liveTrack('SPOT-A'), progressMs: 61_000 })
    mocks.cachedUri.mockImplementation((t: string) => (t === 'track-a' ? 'spotify:track:SPOT-A' : null))

    await playbackSession.takeOver()

    // A transfer carries the context and the playhead with it, so there is nothing
    // to seek. The shape this pins is the one a reissue-based takeover produced:
    // `seekTo` is ownership-gated, and running it while this tab is still a mirror
    // POSTS the position to the outgoing owner — which then drops it, because
    // `executeCommand` refuses to act once it is no longer the owner. The member's
    // track silently restarted at 0:00 and the progress bar believed it.
    expect(mocks.ownershipPost).not.toHaveBeenCalledWith(
      expect.objectContaining({ cmd: expect.objectContaining({ kind: 'seek' }) }),
    )
    expect(mocks.sendPlayerCommand).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'seek' }))
    expect(playbackSession.getSnapshot().anchor?.ms).toBe(61_000)
  })

  it('leaves the previous owner in place when the takeover transfer fails', async () => {
    nextPlayOutcome = IN_PAGE_OK
    setQueue([row('a'), row('b')])
    await startAt('a')
    setOwnership({ isOwner: false, ownerTabId: 'owner-tab', ownerPresent: true })
    mocks.ensureOwner.mockClear()
    mocks.transferPlayback.mockResolvedValueOnce({ ok: false, reason: 'transient' })

    await playbackSession.takeOver()

    expect(mocks.ensureOwner).not.toHaveBeenCalled()
    expect(playbackSession.getSnapshot().isOwner).toBe(false)
    expect(playbackSession.getSnapshot().notice).toMatchObject({ tone: 'error' })
  })

  it('does not drag Connect playback into this tab — only the lease moves', async () => {
    // `ownerRung` stays 'remote': the sound is on a speaker or a phone, so it
    // belongs to the account rather than to any tab.
    setQueue([row('a'), row('b')])
    await startAt('a')
    setOwnership({ isOwner: false, ownerTabId: 'owner-tab', ownerPresent: true })
    expect(playbackSession.getSnapshot().ownerRung).toBe('remote')
    mocks.ensureOwner.mockClear()
    mocks.play.mockClear()
    mocks.readLivePlayback.mockResolvedValue({ ...liveTrack('SPOT-A'), progressMs: 5_000 })
    mocks.cachedUri.mockImplementation((t: string) => (t === 'track-a' ? 'spotify:track:SPOT-A' : null))

    await playbackSession.takeOver()

    // Raising a quality-limited browser device, or re-issuing the live track as a
    // one-URI list (which would discard the album context), would each take
    // something away to gain nothing.
    expect(mocks.transferPlayback).not.toHaveBeenCalled()
    expect(mocks.play).not.toHaveBeenCalled()
    expect(mocks.ensureOwner).toHaveBeenCalledOnce()
    expect(playbackSession.getSnapshot().isOwner).toBe(true)
  })

  it('forwards a drop-start to a present owner whose rung is not yet known', async () => {
    // The state that made this worth a test: `advance()` resets `rung` to null when
    // the queue empties, so an owner that has played and stopped advertises
    // ownerRung === null. A forward gated on rung === 'remote' drops the command
    // here, and the dropped row then plays in neither tab.
    setQueue([])
    setOwnership({ isOwner: false, ownerTabId: 'owner-tab', ownerPresent: true })
    expect(playbackSession.getSnapshot().ownerRung).toBeNull()
    mocks.play.mockClear()
    mocks.ownershipPost.mockClear()

    setQueue([row('a')])
    await playbackSession.onDropped()

    expect(mocks.play).not.toHaveBeenCalled()
    expect(mocks.ownershipPost).toHaveBeenCalledWith({ type: 'command', cmd: { kind: 'play-at', itemId: 'a' } })
  })

  // ── where ownership meets the adoption that landed in #348 ─────────────────
  it('does not read live playback in a mirror — the owner is the only adopter', async () => {
    // Two tabs adopting independently are two writers over one state, each
    // overwriting the other with a slightly older read. The mirror gets the same
    // information from the owner's broadcast, so the read is not just redundant.
    setQueue([row('a')])
    setOwnership({ isOwner: false, ownerTabId: 'owner-tab', ownerPresent: true })
    mocks.readLivePlayback.mockClear()

    await playbackSession.syncFromLive()

    expect(mocks.readLivePlayback).not.toHaveBeenCalled()
  })

  it('still adopts when no tab owns playback', async () => {
    setQueue([row('a')])
    setOwnership({ isOwner: false, ownerTabId: null, ownerPresent: false })
    mocks.readLivePlayback.mockClear()

    await playbackSession.syncFromLive()

    expect(mocks.readLivePlayback).toHaveBeenCalledOnce()
  })

  it('carries external now-playing across the tab boundary', async () => {
    // Without `external` on the wire a mirror renders "nothing is playing" while
    // the owner shows a track — confidently wrong, which is worse than blank.
    setQueue([row('a')])
    mocks.cachedUri.mockReturnValue('spotify:track:SOMETHING-ELSE')
    mocks.readLivePlayback.mockResolvedValue({
      state: 'playing',
      trackId: 'SPOT-UNKNOWN',
      progressMs: 1_000,
      readAtMs: 10,
      durationMs: 200_000,
      track: 'Paranoid Android',
      artist: 'Radiohead',
      artists: [],
      album: 'OK Computer',
      albumSpotifyId: null,
      albumCoverUrl: 'https://example.com/ok-computer.jpg',
      deviceName: '거실 스피커',
      shuffle: null,
      repeat: null,
      volumePercent: null,
      contextUri: null,
      contextType: null,
    })
    await playbackSession.syncFromLive()

    const posted = mocks.ownershipPost.mock.calls
      .map(([m]) => m as { type: string, state?: { external?: unknown } })
      .filter(m => m.type === 'state')
      .at(-1)
    expect(posted?.state?.external).toMatchObject({
      title: 'Paranoid Android',
      albumCoverUrl: 'https://example.com/ok-computer.jpg',
      deviceName: '거실 스피커',
    })
  })

  it('takes the lease before ▶ replaces the queue, because ▶ can raise this tab as the device', async () => {
    setQueue([])
    albumTracks = { 'album-x': ['t1'] }
    setOwnership({ isOwner: false, ownerTabId: 'owner-tab', ownerPresent: true })
    mocks.ensureOwner.mockClear()

    const pending = playbackSession.replaceQueueAndPlay({ kind: 'album', albumId: 'album-x' })
    await settleAll()
    await pending

    expect(mocks.ensureOwner).toHaveBeenCalledOnce()
  })

  it('translates an owner anchor through epoch time into the mirror timeline', async () => {
    setQueue([row('a')])
    await startAt('a')
    const ownerAnchor = playbackSession.getSnapshot().anchor
    const statePosts = mocks.ownershipPost.mock.calls
      .map(([message]) => message as { type: string, state?: unknown })
      .filter(message => message.type === 'state')
    const payload = statePosts.at(-1)?.state as { anchor: { ms: number, anchorEpochMs: number } }
    expect(payload.anchor).toHaveProperty('anchorEpochMs')
    expect(payload.anchor).not.toHaveProperty('wallMs')

    await vi.advanceTimersByTimeAsync(37)
    const ownerElapsed = ownerAnchor ?
      ownerAnchor.ms + (performance.now() - ownerAnchor.wallMs) :
      0
    setOwnership({ isOwner: false, ownerTabId: 'owner-tab', ownerPresent: true })
    receiveOwnership({ type: 'state', from: 'owner-tab', state: payload })

    const mirrorAnchor = playbackSession.getSnapshot().anchor
    const mirrorElapsed = mirrorAnchor ?
      mirrorAnchor.ms + (performance.now() - mirrorAnchor.wallMs) :
      0
    expect(Math.abs(mirrorElapsed - ownerElapsed)).toBeLessThan(5)
  })
})

describe('session-owned seek', () => {
  it('drains the real pre-authoritative event read before starting a fresh playing confirmation', async () => {
    mocks.readLivePlayback.mockResolvedValueOnce(liveTrack('SPOT-X'))
    await playbackSession.syncFromLive()
    mocks.readLivePlayback.mockClear()

    let resolvePreAckRead!: (value: ReturnType<typeof liveTrack>) => void
    const preAckRead = new Promise<ReturnType<typeof liveTrack>>((resolve) => {
      resolvePreAckRead = resolve
    })
    let resolveConfirmation!: (value: ReturnType<typeof liveTrack>) => void
    const confirmation = new Promise<ReturnType<typeof liveTrack>>((resolve) => {
      resolveConfirmation = resolve
    })
    mocks.readLivePlayback
      .mockReturnValueOnce(preAckRead)
      .mockReturnValueOnce(confirmation)
    // Production ordering: the successful command dispatches the event before
    // its promise resolves back to playbackSession.seekTo().
    mocks.sendPlayerCommand.mockImplementationOnce(async () => {
      window.dispatchEvent(new CustomEvent(MYBLOG_PLAYBACK_CHANGED))
      return { ok: true }
    })

    const pending = playbackSession.seekTo(90_000)
    await flushPlaybackStart()

    expect(playbackSession.getSnapshot().anchor?.ms).toBe(90_000)
    expect(mocks.readLivePlayback).toHaveBeenCalledOnce()

    // The pre-ack read says the old position. It must be discarded and merely
    // unlock the genuinely fresh confirmation read.
    resolvePreAckRead({ ...liveTrack('SPOT-X'), progressMs: 12_000 })
    await vi.waitFor(() => expect(mocks.readLivePlayback).toHaveBeenCalledTimes(2))
    expect(playbackSession.getSnapshot().anchor?.ms).toBe(90_000)

    resolveConfirmation({ ...liveTrack('SPOT-X'), progressMs: 91_250 })
    await pending
    expect(playbackSession.getSnapshot().anchor).toEqual({ ms: 91_250, wallMs: 1_000 })
  })

  it('re-anchors optimistically before a playing confirmation resolves', async () => {
    // Anchored at the fake clock's NOW: since Step 2A finding A3 an adopted remote
    // track arms its end read even with `rung: null`, and `readAtMs: 1_000` on a
    // clock that has long passed it reads as a track already over.
    mocks.readLivePlayback.mockResolvedValueOnce({ ...liveTrack('SPOT-X'), readAtMs: performance.now() })
    await playbackSession.syncFromLive()
    mocks.readLivePlayback.mockClear()

    let resolveConfirmation!: (value: ReturnType<typeof liveTrack>) => void
    mocks.readLivePlayback.mockReturnValueOnce(new Promise((resolve) => {
      resolveConfirmation = resolve
    }))

    const pending = playbackSession.seekTo(90_000)
    await vi.advanceTimersByTimeAsync(PLAYBACK_LAG_MS)

    expect(playbackSession.getSnapshot().anchor?.ms).toBe(90_000)
    expect(mocks.readLivePlayback).toHaveBeenCalledOnce()

    resolveConfirmation({ ...liveTrack('SPOT-X'), progressMs: 91_250 })
    await pending
    expect(playbackSession.getSnapshot().anchor).toEqual({ ms: 91_250, wallMs: 1_000 })
  })

  it('keeps the optimistic paused anchor exact without a confirmation read', async () => {
    mocks.readLivePlayback.mockResolvedValueOnce(liveTrack('SPOT-X', 'paused'))
    await playbackSession.syncFromLive()
    mocks.readLivePlayback.mockClear()

    const pending = playbackSession.seekTo(75_432.4)
    await vi.advanceTimersByTimeAsync(PLAYBACK_LAG_MS)
    await pending

    expect(playbackSession.getSnapshot().anchor?.ms).toBe(75_432)
    expect(playbackSession.getSnapshot().playing).toBe(false)
    expect(mocks.readLivePlayback).not.toHaveBeenCalled()
  })

  it('discards a stale confirmation read after a newer authoritative write', async () => {
    mocks.readLivePlayback.mockResolvedValueOnce(liveTrack('SPOT-X'))
    await playbackSession.syncFromLive()

    let resolveConfirmation!: (value: ReturnType<typeof liveTrack>) => void
    mocks.readLivePlayback.mockReturnValueOnce(new Promise((resolve) => {
      resolveConfirmation = resolve
    }))
    const pending = playbackSession.seekTo(80_000)
    await vi.advanceTimersByTimeAsync(PLAYBACK_LAG_MS)
    expect(playbackSession.getSnapshot().anchor?.ms).toBe(80_000)

    await playbackSession.setMode({ kind: 'shuffle', on: true })
    resolveConfirmation({ ...liveTrack('SPOT-X'), progressMs: 12_000 })
    await pending

    expect(playbackSession.getSnapshot().anchor?.ms).toBe(80_000)
    expect(playbackSession.getSnapshot().shuffle).toBe(true)
  })
})

describe('session-owned playback experience axes', () => {
  it('re-resolves capability after a settled transient failure while sharing only overlapping calls', async () => {
    let resolveFirst!: (value: { ok: false, status: 'error' }) => void
    mocks.getStreamingToken.mockReturnValueOnce(new Promise((resolve) => {
      resolveFirst = resolve
    }))

    const first = playbackSession.resolveCapability()
    const overlapping = playbackSession.resolveCapability()
    expect(mocks.getStreamingToken).toHaveBeenCalledOnce()
    resolveFirst({ ok: false, status: 'error' })
    await Promise.all([first, overlapping])
    expect(playbackSession.getSnapshot().capabilityTier).toBe('fallback')

    mocks.getStreamingToken.mockResolvedValueOnce({ ok: true, token: 'tok', expiresAt: Date.now() + 60_000 })
    await playbackSession.resolveCapability()
    expect(mocks.getStreamingToken).toHaveBeenCalledTimes(2)
    expect(playbackSession.getSnapshot().capabilityTier).toBe('full')
  })

  it('publishes an optimistic shuffle change directly from setMode', async () => {
    let resolveMode!: (value: { ok: true }) => void
    mocks.sendPlaybackMode.mockReturnValueOnce(new Promise((resolve) => {
      resolveMode = resolve
    }))

    const pending = playbackSession.setMode({ kind: 'shuffle', on: true })
    expect(playbackSession.getSnapshot().shuffle).toBe(true)
    expect(mocks.readLivePlayback).not.toHaveBeenCalled()

    resolveMode({ ok: true })
    await pending
    expect(playbackSession.getSnapshot().shuffle).toBe(true)
  })

  it('rolls unsupported volume back to its exact pre-write value', async () => {
    mocks.readLivePlayback.mockResolvedValue({ ...liveTrack('SPOT-X'), volumePercent: 37 })
    await playbackSession.syncFromLive()
    mocks.sendPlaybackMode.mockResolvedValueOnce({ ok: false, reason: 'unsupported-on-device' })

    await playbackSession.setMode({ kind: 'volume', percent: 80 })

    expect(playbackSession.getSnapshot().volumePercent).toBe(37)
    expect(mocks.rememberSpotifyTransportProbe).not.toHaveBeenCalled()
  })

  it.each([
    [{ kind: 'shuffle', on: true }, { shuffle: false }],
    [{ kind: 'repeat', mode: 'context' }, { repeat: 'off' }],
    [{ kind: 'volume', percent: 80 }, { volumePercent: 37 }],
  ] as const)('a refused (403) %o goes back to the value the device has', async (cmd, before) => {
    mocks.readLivePlayback.mockResolvedValue({ ...liveTrack('SPOT-X'), shuffle: false, repeat: 'off', volumePercent: 37 })
    await playbackSession.syncFromLive()
    mocks.sendPlaybackMode.mockResolvedValueOnce({ ok: false, reason: 'no-capability' })

    await playbackSession.setMode(cmd)

    expect(playbackSession.getSnapshot()).toMatchObject({ ...before, capabilityTier: 'fallback' })
  })

  it('publishes the active device immediately after a successful transfer', async () => {
    mocks.listDevices.mockResolvedValueOnce({
      ok: true,
      devices: [
        { id: 'phone', name: 'Phone', type: 'Smartphone', isActive: true, isInPage: false },
        { id: 'speaker', name: 'Speaker', type: 'Speaker', isActive: false, isInPage: false },
      ],
    })
    await playbackSession.refreshDevices()

    await playbackSession.transferTo('speaker')

    expect(playbackSession.getSnapshot().activeDeviceId).toBe('speaker')
    expect(playbackSession.getSnapshot().devices?.find(device => device.id === 'speaker')?.isActive).toBe(true)
  })
})

// ── ARCH-playback-authority-convergence Step 1 ──────────────────────────────
// The session is now the ONLY writer of playback truth, so these are its
// regressions rather than the lyrics viewer's. Each one is a bug that shipped.
describe('reconciliation the session owns', () => {
  /** Identity matching is cache-only; the default harness prefix deliberately never matches. */
  function matchQueueRowsToLiveTracks(): void {
    mocks.cachedUri.mockImplementation((trackId: string) => `spotify:track:${trackId}`)
  }

  /** Past the end of a 180s row plus the boundary buffer, with room for one burst gap. */
  const PAST_BOUNDARY_MS = 180_000 + 1_500 + 100

  /**
   * Answer reads in order, each stamped with the CURRENT wall instant.
   *
   * `liveTrack`'s fixed `readAtMs` is fine for tests that never move the clock, and
   * wrong for these: the session ages its anchor by `performance.now() - wallMs` to
   * decide when the next boundary is, so a wall instant from 180 seconds of fake
   * time ago makes it think every track is already over and re-arm instantly.
   */
  function answerReads(...reads: Array<ReturnType<typeof liveTrack>>): void {
    let i = 0
    mocks.readLivePlayback.mockImplementation(async () => {
      const r = reads[Math.min(i, reads.length - 1)]
      i += 1
      return { ...r, readAtMs: performance.now() }
    })
  }

  it('keeps asking at a natural boundary until Spotify stops naming the old track', async () => {
    matchQueueRowsToLiveTracks()
    setQueue([row('a'), row('b')])
    await startAt('a')
    mocks.readLivePlayback.mockClear()
    // The race the single read used to lose: Connect still answers with the track
    // that just ended, and that stale answer is indistinguishable from a real
    // same-track read — so the one-shot re-anchored to the finished track and
    // nothing ever asked again.
    answerReads(
      { ...liveTrack('track-a'), progressMs: 180_000 },
      { ...liveTrack('track-b'), progressMs: 900 },
    )

    await vi.advanceTimersByTimeAsync(PAST_BOUNDARY_MS + 600)

    expect(mocks.readLivePlayback.mock.calls.length).toBeGreaterThan(1)
    expect(playbackSession.getSnapshot().currentItemId).toBe('b')
  })

  it('treats a same-track restart near zero as a new epoch (repeat-one)', async () => {
    matchQueueRowsToLiveTracks()
    setQueue([row('a')])
    await startAt('a')
    mocks.readLivePlayback.mockClear()
    // Repeat `track`: identity never changes, so nothing but the rewound playhead
    // says the song started again.
    answerReads({ ...liveTrack('track-a'), progressMs: 400 })

    // Well past the first burst GAP as well as the boundary: a restart that is not
    // recognised as an answer keeps retrying, and this window is what makes the
    // call-count assertion below able to see that. (It could not, at first — the
    // window ended 100ms after the boundary, so a non-settling burst still managed
    // exactly one read and the test passed against a mutant that had the epoch
    // rule deleted.)
    await vi.advanceTimersByTimeAsync(PAST_BOUNDARY_MS + 2_000)

    expect(playbackSession.getSnapshot().anchor?.ms).toBe(400)
    // Settled on the FIRST read — a restart is an answer, not a reason to retry.
    expect(mocks.readLivePlayback).toHaveBeenCalledTimes(1)
  })

  it('spends one more read after a burst so the LAST change is never the dropped one', async () => {
    const pending: Array<(value: unknown) => void> = []
    mocks.readLivePlayback.mockImplementation(() => new Promise((resolve) => {
      pending.push(resolve)
    }))

    // A → ⏭ B → ⏭ C, all inside one round trip.
    window.dispatchEvent(new CustomEvent(MYBLOG_PLAYBACK_CHANGED))
    window.dispatchEvent(new CustomEvent(MYBLOG_PLAYBACK_CHANGED))
    window.dispatchEvent(new CustomEvent(MYBLOG_PLAYBACK_CHANGED))
    expect(pending).toHaveLength(1)

    pending[0](liveTrack('track-a'))
    await vi.advanceTimersByTimeAsync(0)

    // The trailing read — the whole point. Without it the session settles on A.
    expect(pending).toHaveLength(2)
    pending[1](liveTrack('track-c'))
    await vi.advanceTimersByTimeAsync(0)

    expect(playbackSession.getSnapshot().external?.spotifyTrackId).toBe('track-c')
  })
})

describe('identity follows what actually started', () => {
  // The bug: `resolveTail` filtered unresolvable rows out of a bare string[], so a
  // head with no Spotify id made Spotify start at row 2 while the session recorded
  // row 1 as current — audio and identity disagreeing from the first note, with
  // nothing anywhere able to notice.
  it('adopts the first PLAYABLE row when the pressed row cannot be resolved', async () => {
    setQueue([row('a'), row('b'), row('c')])
    mocks.resolveTail.mockImplementation(async (rows: Array<{ itemId: string, trackId: string }>) => ({
      resolved: rows.filter(r => r.itemId !== 'a').map(r => ({ ...r, uri: `provider:track:${r.trackId}` })),
      failed: rows.filter(r => r.itemId === 'a'),
    }))

    await startAt('a')

    expect(mocks.play).toHaveBeenCalledWith({
      kind: 'uris',
      uris: ['provider:track:track-b', 'provider:track:track-c'],
    })
    expect(playbackSession.getSnapshot().currentItemId).toBe('b')
    // And it SAYS so — a skipped row must not be a mysterious one.
    expect(playbackSession.getSnapshot().notice?.message).toContain('재생할 수 없어')
  })

  it('still names the pressed row when everything resolves', async () => {
    setQueue([row('a'), row('b')])

    await startAt('a')

    expect(playbackSession.getSnapshot().currentItemId).toBe('a')
    expect(playbackSession.getSnapshot().notice).toBeNull()
  })
})

describe('the song position after ▶ and ⏭ is measured', () => {
  /** Reads answer with this as of the instant they are made. */
  let player: { trackId: string, startedAtMs: number }
  const position = () => {
    const { anchor } = playbackSession.getSnapshot()
    return anchor!.ms + performance.now() - anchor!.wallMs
  }
  const real = () => performance.now() - player.startedAtMs

  beforeEach(() => {
    mocks.cachedUri.mockImplementation((trackId: string) => `spotify:track:${trackId}`)
    mocks.readLivePlayback.mockImplementation(async () => ({
      ...liveTrack(player.trackId),
      progressMs: Math.max(0, real()),
      readAtMs: performance.now(),
      durationMs: 180_000,
    }))
  })

  async function playingA(startedMsAgo = 0): Promise<void> {
    player = { trackId: 'track-a', startedAtMs: performance.now() - startedMsAgo }
    setQueue([row('a'), row('b'), row('c')])
    await startAt('a')
    await playbackSession.syncFromLive()
    mocks.readLivePlayback.mockClear()
  }
  const reads = () => mocks.readLivePlayback.mock.calls.length

  it('▶ starts the clock at the position the play read back, not at zero', async () => {
    setQueue([row('a')])
    const anchor = { ms: 430, wallMs: performance.now() }
    mocks.play.mockResolvedValueOnce({ ...OK, anchor })
    await playbackSession.playAt('a')
    expect(playbackSession.getSnapshot().anchor).toEqual(anchor)
  })

  it.each([
    ['⏭', 'a', 'b', () => playbackSession.next()],
    ['⏮', 'b', 'a', () => playbackSession.previous()],
  ])('%s makes one read and takes the real position', async (_, from, to, press) => {
    await playingA()
    if (from !== 'a')
      await startAt(from)
    mocks.readLivePlayback.mockClear()
    await finishPlayback(press())
    // The device starts 700 ms after the command was accepted.
    player = { trackId: `track-${to}`, startedAtMs: performance.now() + 700 }
    expect(Math.round(position() - real())).toBe(700)

    await vi.advanceTimersByTimeAsync(SKIP_CONFIRM_MS)
    expect(Math.round(position() - real())).toBe(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(reads()).toBe(1)
    expect(playbackSession.getSnapshot().currentItemId).toBe(to)
  })

  it('ignores an answer that still names the song just left, and never deletes its row', async () => {
    // Skipped near its end: adopting the late answer would make A current again at
    // 175 s, and the next change would delete it as finished.
    await playingA(170_000)
    await finishPlayback(playbackSession.next())
    await vi.advanceTimersByTimeAsync(SKIP_CONFIRM_MS)
    expect(reads()).toBe(1)
    expect(playbackSession.getSnapshot().currentItemId).toBe('b')

    await vi.advanceTimersByTimeAsync(10_000)
    player = { trackId: 'track-b', startedAtMs: performance.now() - 12_000 }
    await playbackSession.syncFromLive()
    expect(mocks.deleteBucketItem).not.toHaveBeenCalled()
    expect(queueIds()).toEqual(['a', 'b', 'c'])
  })

  it('ignores the same song from before the skip (a track queued twice in a row)', async () => {
    player = { trackId: 'track-a', startedAtMs: performance.now() - 170_000 }
    setQueue([row('a'), { ...row('b'), trackId: 'track-a' }])
    await startAt('a')
    await finishPlayback(playbackSession.next())
    await vi.advanceTimersByTimeAsync(SKIP_CONFIRM_MS)
    expect(position()).toBeLessThan(5_000)
  })

  it('makes no read once a newer press has replaced the guess', async () => {
    await playingA()
    await finishPlayback(playbackSession.next())
    await finishPlayback(playbackSession.togglePlay())
    await vi.advanceTimersByTimeAsync(10_000)
    expect(reads()).toBe(0)
  })
})

describe('spotify queue jump', () => {
  const items = [
    { id: 'now', uri: 'spotify:track:now', name: 'Now', artist: null, mediaType: 'track' as const },
    { id: 'target', uri: 'spotify:track:target', name: 'Target', artist: null, mediaType: 'track' as const },
  ]

  it('reports the jump once Spotify names the target track', async () => {
    mocks.readLivePlayback.mockResolvedValue(liveTrack('target'))

    const pending = playbackSession.jumpToSpotifyQueue(items, 1, null)
    await vi.advanceTimersByTimeAsync(5_000)

    await expect(pending).resolves.toEqual({ ok: true })
    expect(mocks.play).toHaveBeenCalledWith({ kind: 'uris', uris: ['spotify:track:target'] })
  })

  // The bug this replaces: `confirmJump` discarded confirmTransport's boolean, so a
  // spent budget left the viewer showing the target track forever while Spotify
  // played something else.
  it('reconciles to what is really playing when the confirmation budget runs out', async () => {
    mocks.readLivePlayback.mockResolvedValue(liveTrack('now'))

    const pending = playbackSession.jumpToSpotifyQueue(items, 1, null)
    await vi.advanceTimersByTimeAsync(10_000)

    await expect(pending).resolves.toEqual({ ok: false, reason: 'unconfirmed' })
    // Not left on the optimistic target — the session believes the truth.
    expect(playbackSession.getSnapshot().external?.spotifyTrackId).toBe('now')
    expect(playbackSession.getSnapshot().notice?.message).toContain('넘어가지 못했어요')
  })

  // Found by the Step 1 browser clickthrough, not by this suite: on a cold start
  // (`NO_ACTIVE_DEVICE`) the ladder falls to rung 2 and raises THIS tab as the SDK
  // device, but `JumpOutcome` dropped `rung`/`degraded` on the floor. The session
  // therefore stayed on `rung: null` — no 음질 제한 notice, and every mirror tab
  // read `ownerRung: null` and kept a live transport over audio it does not hold.
  it('adopts the rung the jump actually landed on, so mirrors see the in-page owner', async () => {
    nextPlayOutcome = IN_PAGE_OK
    mocks.readLivePlayback.mockResolvedValue(liveTrack('target'))

    const pending = playbackSession.jumpToSpotifyQueue(items, 1, null)
    await vi.advanceTimersByTimeAsync(5_000)
    await expect(pending).resolves.toEqual({ ok: true })

    expect(playbackSession.getSnapshot().rung).toBe('in-page')
    expect(playbackSession.getSnapshot().degraded).toBe(true)
    expect(playbackSession.getSnapshot().notice?.message).toContain('음질 제한')

    // The half of the gate the RFC's A3 is about: a mirror of this owner must be
    // told the audio is inside another tab.
    setOwnership({ isOwner: false, ownerTabId: 'owner-tab', ownerPresent: true })
    expect(playbackSession.getSnapshot().ownerRung).toBe('in-page')
  })

  it('leaves a remote jump undegraded and mirrors in control', async () => {
    nextPlayOutcome = OK
    mocks.readLivePlayback.mockResolvedValue(liveTrack('target'))

    const pending = playbackSession.jumpToSpotifyQueue(items, 1, null)
    await vi.advanceTimersByTimeAsync(5_000)
    await expect(pending).resolves.toEqual({ ok: true })

    expect(playbackSession.getSnapshot().rung).toBe('remote')
    expect(playbackSession.getSnapshot().degraded).toBe(false)
    expect(playbackSession.getSnapshot().notice).toBeNull()
  })

  it('forwards to the owning tab instead of acting from a mirror', async () => {
    setOwnership({ isOwner: false, ownerTabId: 'other-tab', ownerPresent: true })

    await expect(playbackSession.jumpToSpotifyQueue(items, 1, null)).resolves.toEqual({ ok: false, reason: 'forwarded' })

    expect(mocks.play).not.toHaveBeenCalled()
    expect(mocks.ownershipPost).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'command', cmd: expect.objectContaining({ kind: 'queue-jump', index: 1 }) }),
    )
  })
})

describe('every mutation passes the same ownership gate', () => {
  beforeEach(() => {
    setOwnership({ isOwner: false, ownerTabId: 'other-tab', ownerPresent: true })
  })

  it('forwards shuffle/repeat/volume rather than writing from a mirror', async () => {
    await expect(playbackSession.setMode({ kind: 'volume', percent: 70 })).resolves.toBeNull()

    expect(mocks.sendPlaybackMode).not.toHaveBeenCalled()
    expect(mocks.ownershipPost).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'command', cmd: { kind: 'mode', cmd: { kind: 'volume', percent: 70 } } }),
    )
  })

  it('forwards a device transfer rather than moving playback from a mirror', async () => {
    await playbackSession.transferTo('speaker')

    expect(mocks.transferPlayback).not.toHaveBeenCalled()
    expect(mocks.ownershipPost).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'command', cmd: { kind: 'transfer', deviceId: 'speaker' } }),
    )
  })

  it('says a forwarded transfer was sent, and carries keepPaused to the owner', async () => {
    await expect(playbackSession.transferTo('speaker', { keepPaused: true })).resolves.toEqual({ ok: false, reason: 'forwarded' })

    expect(mocks.ownershipPost).toHaveBeenCalledWith({ type: 'command', cmd: { kind: 'transfer', deviceId: 'speaker', keepPaused: true } })
  })

  it('does not call it sent when nobody owns playback and the claim fails', async () => {
    setOwnership({ isOwner: false, ownerTabId: null, ownerPresent: false })
    mocks.ensureOwner.mockResolvedValueOnce(false)

    await expect(playbackSession.transferTo('speaker')).resolves.toEqual({ ok: false, reason: 'transient' })
  })

  it.each([
    ['keeps a paused song paused', { keepPaused: true }, true],
    ['plays for an older tab that does not send the field', {}, undefined],
  ])('the owner %s', async (_, extra, keepPaused) => {
    setOwnership({ isOwner: true, ownerTabId: 'test-tab', ownerPresent: true })
    receiveOwnership({ type: 'command', from: 'mirror-tab', cmd: { kind: 'transfer', deviceId: 'speaker', ...extra } })
    await vi.advanceTimersByTimeAsync(1)

    expect(mocks.transferPlayback).toHaveBeenCalledWith('speaker', { keepPaused })
  })

  it('the owner says a forwarded transfer failed, and takes that back once one works', async () => {
    setOwnership({ isOwner: true, ownerTabId: 'test-tab', ownerPresent: true })
    const send = async () => {
      receiveOwnership({ type: 'command', from: 'mirror-tab', cmd: { kind: 'transfer', deviceId: 'speaker' } })
      await vi.advanceTimersByTimeAsync(1)
    }
    mocks.transferPlayback.mockResolvedValueOnce({ ok: false, reason: 'transient' })

    await send()
    expect(playbackSession.getSnapshot().notice).toMatchObject({ tone: 'error', message: '기기를 바꾸지 못했어요. 잠시 후 다시 시도해 주세요' })

    await send()
    expect(playbackSession.getSnapshot().notice).toBeNull()
  })

  describe('a mirror asks for a row the owner has not read yet', () => {
    beforeEach(() => {
      setOwnership({ isOwner: true, ownerTabId: 'test-tab', ownerPresent: true })
      setQueue([row('a')])
      mocks.listBuckets.mockClear()
    })
    const ask = (itemId: string) => receiveOwnership({ type: 'command', from: 'mirror-tab', cmd: { kind: 'play-at', itemId } })

    it('reads the tree once and plays it', async () => {
      server = [row('a'), row('new')]

      ask('new')
      await settleAll()

      expect(mocks.listBuckets).toHaveBeenCalledTimes(1)
      expect(playbackSession.getSnapshot().currentItemId).toBe('new')
    })

    it('stops after that one read when the row is really gone', async () => {
      ask('gone')
      await settleAll()

      expect(mocks.listBuckets).toHaveBeenCalledTimes(1)
      expect(mocks.play).not.toHaveBeenCalled()
    })

    it('does not read the tree for a row it already has', async () => {
      ask('a')
      await settleAll()

      expect(mocks.listBuckets).not.toHaveBeenCalled()
      expect(playbackSession.getSnapshot().currentItemId).toBe('a')
    })

    it('lets a later press win over one still waiting for the tree', async () => {
      server = [row('a'), row('new')]
      mocks.listBuckets.mockImplementationOnce(() => afterWriteLag(() => [bucket(server)]))

      ask('new')
      ask('a')
      await settleAll()

      expect(mocks.play).toHaveBeenCalledTimes(1)
      expect(playbackSession.getSnapshot().currentItemId).toBe('a')
    })
  })

  // "이 브라우저" raises an SDK device in THIS tab, so forwarding it would raise the
  // wrong one. It claims the lease instead — which is what stops a mirror ending up
  // as a second SDK device while the lease sits elsewhere.
  it('claims the lease before raising this tab as the in-page device', async () => {
    await playbackSession.transferTo('', { raiseInPageFirst: true })

    expect(mocks.ensureOwner).toHaveBeenCalled()
    expect(mocks.transferPlayback).toHaveBeenCalledWith('', { raiseInPageFirst: true })
    expect(playbackSession.getSnapshot().isOwner).toBe(true)
  })

  it('does not raise a device when the lease cannot be taken', async () => {
    mocks.ensureOwner.mockResolvedValueOnce(false)

    await expect(playbackSession.transferTo('', { raiseInPageFirst: true })).resolves.toMatchObject({ ok: false })
    expect(mocks.transferPlayback).not.toHaveBeenCalled()
  })
})

// ── ARCH-playback-authority-convergence Step 2 ────────────────────────────────
// One invariant, asserted the same way in every case below: the URI list Spotify
// was last told to execute equals the visible order from the current row onward.
// Asserting the ISSUED LIST rather than "a play happened" is the point — the whole
// defect class was a session that believed an order it had never sent.
describe('queue execution invariant', () => {
  const REISSUE_MS = 300

  /** The `uris` of the most recent `play()` — what Spotify is actually executing. */
  function issuedUris(): string[] | null {
    const calls = mocks.play.mock.calls
    const last = calls[calls.length - 1]?.[0]
    return last && last.kind === 'uris' ? last.uris : null
  }

  /** The visible order from the current row onward, as URIs. */
  function visibleFromCurrent(): string[] {
    const items = playbackQueue().items
    const i = items.findIndex(item => item.itemId === playbackSession.getSnapshot().currentItemId)
    return items.slice(i < 0 ? 0 : i).map(item => `provider:track:${item.trackId}`)
  }

  function expectInvariant(): void {
    expect(issuedUris()).toEqual(visibleFromCurrent())
  }

  /** Let the coalescing window close and the reissue's own round trip land. */
  async function settleReissue(): Promise<void> {
    await vi.advanceTimersByTimeAsync(REISSUE_MS + PLAYBACK_LAG_MS)
    await vi.advanceTimersByTimeAsync(PLAYBACK_LAG_MS)
  }

  beforeEach(() => {
    // The reissue's `seekTo` performs a confirmation read while playing; leaving the
    // default `idle` in place would make adoption clear the current row and hide the
    // very state these tests assert.
    mocks.readLivePlayback.mockResolvedValue({ state: 'unavailable' })
  })

  it('reorders the future tail into the player, not just the screen (D1)', async () => {
    setQueue([row('a'), row('b'), row('c')])
    await startAt('a')
    expect(issuedUris()).toEqual(['provider:track:track-a', 'provider:track:track-b', 'provider:track:track-c'])
    mocks.play.mockClear()

    setQueue([row('a'), row('c'), row('b')])
    await settleReissue()

    expect(issuedUris()).toEqual(['provider:track:track-a', 'provider:track:track-c', 'provider:track:track-b'])
    expectInvariant()
  })

  it('restores the playhead across the reissue instead of restarting the track', async () => {
    setQueue([row('a'), row('b'), row('c')])
    mocks.cachedUri.mockImplementation((t: string) => (t === 'track-a' ? 'spotify:track:SPOT-A' : null))
    await startAt('a')
    // One live read so the session actually knows the track's duration; the assert
    // at the end is that the reissue does not throw that away.
    // `readAtMs` is an ABSOLUTE performance timestamp, and `liveTrack` pins it to
    // 1_000 — fine at the top of the file, order-dependent anywhere else, because
    // `positionNow()` then measures from the start of the whole run. Anchor it to
    // the clock this test is actually on.
    mocks.readLivePlayback.mockResolvedValueOnce({ ...liveTrack('SPOT-A'), progressMs: 0, readAtMs: performance.now() })
    await playbackSession.syncFromLive()
    expect(playbackSession.getSnapshot().durationMs).toBe(240_000)
    mocks.readLivePlayback.mockResolvedValue({ state: 'unavailable' })
    await vi.advanceTimersByTimeAsync(60_000)
    mocks.sendPlayerCommand.mockClear()

    setQueue([row('a'), row('c'), row('b')])
    await settleReissue()

    // Captured immediately before the write, so it is the coalescing window past
    // the mutation — early by the round trip, never late.
    expect(mocks.sendPlayerCommand).toHaveBeenCalledWith({ kind: 'seek', positionMs: 60_300 })
    expect(playbackSession.getSnapshot().anchor?.ms).toBe(60_300)
    // The track did not change, so the duration we already knew is still right —
    // nulling it (as a fresh `playFrom` does) would drop `adoptLive`'s completion
    // gate onto the row's coarser fallback at exactly the moment the playhead is
    // being restored near the end.
    expect(playbackSession.getSnapshot().durationMs).toBe(240_000)
  })

  it('sends a deleted future row out of the player (C2)', async () => {
    setQueue([row('a'), row('b'), row('c')])
    await startAt('a')
    mocks.play.mockClear()

    setQueue([row('a'), row('c')])
    await settleReissue()

    expect(issuedUris()).toEqual(['provider:track:track-a', 'provider:track:track-c'])
    expectInvariant()
  })

  it('sends an appended row out of the player while it is still playing', async () => {
    setQueue([row('a'), row('b')])
    await startAt('a')
    mocks.play.mockClear()

    setQueue([row('a'), row('b'), row('d')])
    await settleReissue()

    expect(issuedUris()).toEqual(['provider:track:track-a', 'provider:track:track-b', 'provider:track:track-d'])
    expectInvariant()
  })

  it('appends after the current row was originally LAST — the tail that did not exist when the play was issued', async () => {
    setQueue([row('a')])
    await startAt('a')
    expect(issuedUris()).toEqual(['provider:track:track-a'])
    mocks.play.mockClear()

    setQueue([row('a'), row('b')])
    await settleReissue()

    // Before this step the appended row was unreachable: Spotify's frozen list was
    // one track long and simply ended.
    expect(issuedUris()).toEqual(['provider:track:track-a', 'provider:track:track-b'])
    expectInvariant()
  })

  it('leaves the player alone when only rows BEFORE the current one change', async () => {
    setQueue([row('a'), row('b'), row('c')])
    await startAt('b')
    mocks.play.mockClear()

    setQueue([row('x'), row('a'), row('b'), row('c')])
    await settleReissue()

    // Nothing that plays next changed, so the member is charged no restart.
    expect(mocks.play).not.toHaveBeenCalled()
    expect(playbackSession.getSnapshot().currentItemId).toBe('b')
  })

  it('defers a reissue while PAUSED and pays it with the resume, in the visible order', async () => {
    setQueue([row('a'), row('b'), row('c')])
    await startAt('a')
    await vi.advanceTimersByTimeAsync(30_000)
    await finishPlayback(playbackSession.togglePlay())
    expect(playbackSession.getSnapshot().playing).toBe(false)
    mocks.play.mockClear()
    mocks.sendPlayerCommand.mockClear()

    setQueue([row('a'), row('c'), row('b')])
    await settleReissue()
    // Starting audio nobody asked for is the worse failure — nothing is issued yet.
    expect(mocks.play).not.toHaveBeenCalled()

    const resuming = playbackSession.togglePlay()
    // The resume pays for two round trips — the reissued play, then the seek that
    // puts the playhead back — so one lag is not enough to drain it.
    await vi.advanceTimersByTimeAsync(PLAYBACK_LAG_MS * 3)
    await resuming

    // The resume IS the reissue: no plain `play` transport command was needed.
    expect(mocks.sendPlayerCommand).not.toHaveBeenCalledWith({ kind: 'play' })
    expect(issuedUris()).toEqual(['provider:track:track-a', 'provider:track:track-c', 'provider:track:track-b'])
    expect(playbackSession.getSnapshot().playing).toBe(true)
    expectInvariant()
  })

  it('defers an APPEND made while paused too, and resumes into the grown tail', async () => {
    // Named separately from the reorder case above because the RFC's verification
    // list names it separately: an append is the mutation a member is most likely
    // to make with the music stopped, and it is also the one where "the row is
    // simply there when I press play" is the whole expectation.
    setQueue([row('a'), row('b')])
    await startAt('a')
    await finishPlayback(playbackSession.togglePlay())
    expect(playbackSession.getSnapshot().playing).toBe(false)
    mocks.play.mockClear()

    setQueue([row('a'), row('b'), row('d')])
    await settleReissue()
    expect(mocks.play).not.toHaveBeenCalled()

    const resuming = playbackSession.togglePlay()
    await vi.advanceTimersByTimeAsync(PLAYBACK_LAG_MS * 3)
    await resuming

    expect(issuedUris()).toEqual(['provider:track:track-a', 'provider:track:track-b', 'provider:track:track-d'])
    expect(playbackSession.getSnapshot().playing).toBe(true)
    expectInvariant()
  })

  it('coalesces a burst of edits into ONE reissue, so a drag costs one restart', async () => {
    setQueue([row('a'), row('b'), row('c'), row('d')])
    await startAt('a')
    mocks.play.mockClear()

    setQueue([row('a'), row('c'), row('b'), row('d')])
    await vi.advanceTimersByTimeAsync(50)
    setQueue([row('a'), row('c'), row('d'), row('b')])
    await vi.advanceTimersByTimeAsync(50)
    setQueue([row('a'), row('d'), row('c'), row('b')])
    await settleReissue()

    expect(mocks.play).toHaveBeenCalledTimes(1)
    expect(issuedUris()).toEqual([
      'provider:track:track-a',
      'provider:track:track-d',
      'provider:track:track-c',
      'provider:track:track-b',
    ])
    expectInvariant()
  })

  it('holds the invariant across a natural completion without reissuing for the finished row', async () => {
    setQueue([row('a'), row('b'), row('c')])
    await startAt('a')
    mocks.play.mockClear()

    await finishPlayback(playbackSession.onCompleted())
    await settleReissue()

    // The completion's own DELETE is a store write like any other. It must NOT read
    // as a member edit: the advance already issued the correct list, and a second
    // reissue on top of it would be an audible restart of the track that just began.
    expect(mocks.play).toHaveBeenCalledTimes(1)
    expect(playbackSession.getSnapshot().currentItemId).toBe('b')
    expect(issuedUris()).toEqual(['provider:track:track-b', 'provider:track:track-c'])
    expectInvariant()
  })

  it('holds the invariant when the CURRENT row is deleted', async () => {
    setQueue([row('a'), row('b'), row('c')])
    await startAt('a')
    mocks.play.mockClear()

    const removing = playbackSession.onRemoved('a')
    await flushPlaybackStart()
    await finishPlayback(removing)
    await settleReissue()

    expect(playbackSession.getSnapshot().currentItemId).toBe('b')
    expect(issuedUris()).toEqual(['provider:track:track-b', 'provider:track:track-c'])
    expectInvariant()
  })

  it('keeps duplicate tracks distinct by ROW, so reordering one occurrence moves only it (D8)', async () => {
    const dupe = { ...row('b'), trackId: 'track-a' }
    setQueue([row('a'), dupe, row('c')])
    await startAt('a')
    mocks.play.mockClear()

    setQueue([row('a'), row('c'), dupe])
    await settleReissue()

    expect(issuedUris()).toEqual(['provider:track:track-a', 'provider:track:track-c', 'provider:track:track-a'])
    expectInvariant()
  })

  it('keeps a pending reissue owed across a track change we did not issue', async () => {
    setQueue([row('a'), row('b'), row('c')])
    mocks.cachedUri.mockImplementation((t: string) =>
      t === 'track-a' ? 'spotify:track:SPOT-A' : t === 'track-b' ? 'spotify:track:SPOT-B' : null)
    await startAt('a')
    mocks.play.mockClear()

    // The member appends a row, then — inside the coalescing window, before the
    // reissue goes out — skips from their phone. The row changes without any play
    // of ours, so Spotify is still executing the list issued for the OLD row: the
    // append is still owed, and re-basing the signature on the row change alone
    // would quietly write the debt off and strand the appended track forever.
    setQueue([row('a'), row('b'), row('c'), row('d')])
    await vi.advanceTimersByTimeAsync(100)
    mocks.readLivePlayback.mockResolvedValue({ ...liveTrack('SPOT-B'), progressMs: 3_000 })
    await playbackSession.syncFromLive()
    expect(playbackSession.getSnapshot().currentItemId).toBe('b')

    await settleReissue()

    expect(issuedUris()).toEqual(['provider:track:track-b', 'provider:track:track-c', 'provider:track:track-d'])
    expectInvariant()
  })

  it('keeps a FAILED reissue owed, so a later track change cannot write it off', async () => {
    setQueue([row('a'), row('b'), row('c'), row('d')])
    mocks.cachedUri.mockImplementation((t: string) =>
      t === 'track-a' ? 'spotify:track:SPOT-A' : t === 'track-b' ? 'spotify:track:SPOT-B' : null)
    await startAt('a')

    nextPlayOutcome = FAILURE
    setQueue([row('a'), row('c'), row('b'), row('d')])
    await settleReissue()
    expect(playbackSession.getSnapshot().notice).toMatchObject({ tone: 'error' })
    nextPlayOutcome = OK
    mocks.play.mockClear()

    // Spotify advances on its own — no play of ours, so its frozen list is still
    // the pre-reorder one and the debt is still real.
    mocks.readLivePlayback.mockResolvedValue({ ...liveTrack('SPOT-B'), progressMs: 3_000 })
    await playbackSession.syncFromLive()
    expect(playbackSession.getSnapshot().currentItemId).toBe('b')

    // Now an edit that touches only a row the member has ALREADY heard. It cannot
    // change what plays next, so it is invisible to a signature that was re-based
    // at the track change — and that is the whole point: if the failure had cleared
    // the debt, `patch` would have re-based here, this write would compare equal,
    // and the member's reorder would be lost with the error notice long since
    // replaced. The debt standing is what makes this reissue.
    setQueue([row('c'), row('b'), row('d')])
    await settleReissue()
    expect(issuedUris()).toEqual(['provider:track:track-b', 'provider:track:track-d'])
    expectInvariant()
  })

  it('does not trust, after promotion, the baseline it kept while a mirror', async () => {
    setQueue([row('a'), row('b'), row('c')])
    await startAt('a')
    setOwnership({ isOwner: false, ownerTabId: 'owner-tab', ownerPresent: true })
    mocks.play.mockClear()

    // As a mirror this tab watched an edit go by and kept its baseline level with
    // it — it never writes playback, and it has no way to learn what the OWNER
    // actually issued.
    setQueue([row('a'), row('c'), row('b')])
    await settleReissue()
    expect(mocks.play).not.toHaveBeenCalled()

    // The owner tab goes away and this one is promoted.
    setOwnership({ isOwner: true, ownerTabId: 'test-tab', ownerPresent: true })

    // A write that leaves the visible order exactly where the mirror last saw it —
    // a revalidate, or an edit to a row already heard. Carrying the mirror-era
    // baseline forward makes this compare EQUAL and issue nothing, leaving Spotify
    // executing whatever the dead tab left behind with nothing tracking the
    // divergence. The baseline a mirror kept is a guess, not a fact: it never wrote
    // playback and never learned what the owner actually issued.
    setQueue([row('a'), row('c'), row('b')])
    await settleReissue()

    expect(issuedUris()).toEqual(['provider:track:track-a', 'provider:track:track-c', 'provider:track:track-b'])
    expectInvariant()
  })

  it('does not let a transient un-anchoring write off a debt owed while paused', async () => {
    setQueue([row('a'), row('b'), row('c')])
    mocks.cachedUri.mockImplementation((t: string) => (t === 'track-a' ? 'spotify:track:SPOT-A' : null))
    await startAt('a')
    await finishPlayback(playbackSession.togglePlay())
    expect(playbackSession.getSnapshot().playing).toBe(false)

    // Edited while paused → owed, not issued.
    setQueue([row('a'), row('c'), row('b')])
    await settleReissue()
    mocks.play.mockClear()

    // A live read that matches no row un-anchors the session. A store write landing
    // in that window sees a null signature — and must not take it as licence to
    // forget what the member did, because the row comes straight back.
    mocks.readLivePlayback.mockResolvedValue({ ...liveTrack('SPOT-ELSEWHERE', 'paused'), progressMs: 1_000 })
    await playbackSession.syncFromLive()
    expect(playbackSession.getSnapshot().currentItemId).toBeNull()
    setQueue([row('a'), row('c'), row('b'), row('d')])
    await settleReissue()

    mocks.readLivePlayback.mockResolvedValue({ ...liveTrack('SPOT-A', 'paused'), progressMs: 1_000 })
    await playbackSession.syncFromLive()
    expect(playbackSession.getSnapshot().currentItemId).toBe('a')

    const resuming = playbackSession.togglePlay()
    await vi.advanceTimersByTimeAsync(PLAYBACK_LAG_MS * 3)
    await resuming

    expect(issuedUris()).toEqual([
      'provider:track:track-a',
      'provider:track:track-c',
      'provider:track:track-b',
      'provider:track:track-d',
    ])
    expectInvariant()
  })

  it('never reissues from a MIRROR — only the owner writes playback', async () => {
    setQueue([row('a'), row('b'), row('c')])
    await startAt('a')
    setOwnership({ isOwner: false, ownerTabId: 'owner-tab', ownerPresent: true })
    mocks.play.mockClear()

    setQueue([row('a'), row('c'), row('b')])
    await settleReissue()

    expect(mocks.play).not.toHaveBeenCalled()
  })

  it('does not reissue for a queue edit while playback is EXTERNAL', async () => {
    setQueue([row('a'), row('b')])
    mocks.readLivePlayback.mockResolvedValue(liveTrack('SPOT-OUTSIDE'))
    mocks.cachedUri.mockImplementation(() => 'provider:track:something-else')
    await playbackSession.syncFromLive()
    expect(playbackSession.getSnapshot().external).not.toBeNull()
    mocks.play.mockClear()

    setQueue([row('a'), row('b'), row('c')])
    await settleReissue()

    // Our list is not driving that audio, so there is no order to be authoritative
    // about — reissuing would seize playback the member started somewhere else.
    expect(mocks.play).not.toHaveBeenCalled()
  })

  it('says so, and leaves audio alone, when the sounding row cannot head the reissue', async () => {
    setQueue([row('a'), row('b'), row('c')])
    await startAt('a')
    mocks.play.mockClear()
    mocks.resolveTail.mockImplementationOnce(async (rows: Array<{ itemId: string, trackId: string }>) => ({
      resolved: rows.slice(1).map(r => ({ ...r, uri: `provider:track:${r.trackId}` })),
      failed: [rows[0]],
    }))

    setQueue([row('a'), row('c'), row('b')])
    await settleReissue()

    expect(mocks.play).not.toHaveBeenCalled()
    expect(playbackSession.getSnapshot()).toMatchObject({
      currentItemId: 'a',
      playing: true,
      notice: { tone: 'error', message: '바꾼 순서대로 재생하지 못해요. 잠시 후 다시 시도해 주세요' },
    })

    // And the debt stands, exactly as on the play-failed branch: a later track
    // change must not be able to re-base the discrepancy away and leave the queue
    // lying with the notice long since replaced.
    mocks.readLivePlayback.mockResolvedValue({ ...liveTrack('SPOT-B'), progressMs: 3_000, readAtMs: performance.now() })
    mocks.cachedUri.mockImplementation((t: string) => (t === 'track-b' ? 'spotify:track:SPOT-B' : null))
    await playbackSession.syncFromLive()
    expect(playbackSession.getSnapshot().currentItemId).toBe('b')
    setQueue([row('c'), row('b')])
    await settleReissue()

    expect(issuedUris()).toEqual(['provider:track:track-b'])
    expectInvariant()
  })

  it('a mode in flight does not starve the queue reissue', async () => {
    // `reissueFromCurrent` gives up after a bounded number of busy waits and says
    // NOTHING when it does, so counting a volume drag as "the player is busy"
    // meant a long drag silently cancelled the reissue and the visible order
    // stopped being the order that plays.
    setQueue([row('a'), row('b'), row('c')])
    await startAt('a')
    mocks.play.mockClear()

    let releaseVolume!: () => void
    mocks.sendPlaybackMode.mockImplementationOnce(() => new Promise((resolve) => {
      releaseVolume = () => resolve({ ok: true })
    }))
    void playbackSession.setMode({ kind: 'volume', percent: 80 })
    await flushPlaybackStart()
    expect(playbackSession.getSnapshot().transportBusy).toBe(true)

    setQueue([row('a'), row('c'), row('b')])
    await settleReissue()
    expect(issuedUris()).toEqual([
      'provider:track:track-a',
      'provider:track:track-c',
      'provider:track:track-b',
    ])
    releaseVolume()
    expectInvariant()
  })

  it('stops re-arming after a bounded number of busy waits', async () => {
    setQueue([row('a'), row('b'), row('c')])
    await startAt('a')
    mocks.play.mockClear()
    // A transport call that never settles. `play()` and `sendPlayerCommand()` carry
    // no abort signal, so `busy` can stay set with nothing left to clear it — and a
    // reissue that steps aside for a busy session would otherwise re-arm forever in
    // a tab nobody is looking at. A seek is used rather than a play because a play
    // settles the debt itself on the way out, which would hide the difference.
    let releaseHang!: () => void
    mocks.sendPlayerCommand.mockImplementationOnce(() => new Promise((resolve) => {
      releaseHang = () => resolve({ ok: true })
    }))
    void playbackSession.seekTo(1_000)
    await flushPlaybackStart()
    // `transportBusy`, not `busy`, since Step 3 split the two — a coalescing
    // command no longer claims the flag that disables the controls. The invariant
    // under test is unchanged: a reissue steps aside for an in-flight player call.
    expect(playbackSession.getSnapshot().transportBusy).toBe(true)

    setQueue([row('a'), row('c'), row('b')])
    await vi.advanceTimersByTimeAsync(300 * 40)
    releaseHang()
    await vi.advanceTimersByTimeAsync(300 * 4 + PLAYBACK_LAG_MS * 2)

    // The attempt was abandoned, not left pending: nothing fires once the session
    // frees up.
    expect(mocks.play).not.toHaveBeenCalled()

    // The DEBT still stands, though — the member's next edit pays it.
    setQueue([row('a'), row('c'), row('b'), row('d')])
    await settleReissue()
    expect(issuedUris()).toEqual([
      'provider:track:track-a',
      'provider:track:track-c',
      'provider:track:track-b',
      'provider:track:track-d',
    ])
    expectInvariant()
  })
})

// ── ARCH-playback-authority-convergence Step 3 ───────────────────────────────

describe('capability splits into a durable half and a recoverable one (E1)', () => {
  // 403 and 404 were ONE reason (`no-capability`) until this step, and the session
  // answered it by degrading the tier and writing the transport probe that the
  // settings matrix and the help page read as "Spotify가 컨트롤을 거절했어요 —
  // 보통 Premium이 아닐 때". A member whose phone had simply gone to sleep got that
  // sentence, and nothing ever cleared it.
  async function playingExternal(): Promise<void> {
    mocks.readLivePlayback.mockResolvedValue(liveTrack('track-x'))
    await playbackSession.syncFromLive()
    await vi.advanceTimersByTimeAsync(1)
  }

  it('404 records a RECOVERABLE state: no tier degrade, no probe, and a device clears it', async () => {
    await playbackSession.resolveCapability()
    expect(playbackSession.getSnapshot().capabilityTier).toBe('full')
    await playingExternal()

    mocks.sendPlayerCommand.mockResolvedValue({ ok: false, reason: 'no-active-device' })
    await playbackSession.togglePlay()

    const after = playbackSession.getSnapshot()
    expect(after.noActiveDevice).toBe(true)
    expect(after.capabilityTier).toBe('full')
    expect(mocks.rememberSpotifyTransportProbe).not.toHaveBeenCalledWith('no-capability')
    expect(after.notice?.reason).toBe('no-active-device')

    // The recovery: the member opens Spotify and the device list has one in it.
    mocks.listDevices.mockResolvedValue({ ok: true, devices: [{ id: 'dev-1', name: 'Phone', isActive: true, isInPage: false }] })
    await playbackSession.refreshDevices()
    expect(playbackSession.getSnapshot().noActiveDevice).toBe(false)
  })

  // The control. Without it, the assertions above could pass on a session that had
  // simply stopped degrading on ANY failure, which would be a worse bug than the
  // one being fixed.
  it('403 still degrades the tier and writes the probe, unchanged', async () => {
    await playbackSession.resolveCapability()
    await playingExternal()

    mocks.sendPlayerCommand.mockResolvedValue({ ok: false, reason: 'no-capability' })
    await playbackSession.togglePlay()

    const after = playbackSession.getSnapshot()
    expect(after.capabilityTier).toBe('fallback')
    expect(after.noActiveDevice).toBe(false)
    expect(mocks.rememberSpotifyTransportProbe).toHaveBeenCalledWith('no-capability')
    expect(after.notice?.reason).toBe('no-capability')
  })

  describe('a 403 that is only a restriction', () => {
    const RESTRICTED = { ok: false, reason: 'transient', restricted: true } as const

    it('⏸ on a song already paused elsewhere reads once and shows it paused, with no error', async () => {
      await playbackSession.resolveCapability()
      await playingExternal()
      mocks.readLivePlayback.mockClear()
      mocks.readLivePlayback.mockResolvedValue(liveTrack('track-x', 'paused'))
      mocks.sendPlayerCommand.mockResolvedValue(RESTRICTED)

      await playbackSession.togglePlay()

      expect(mocks.readLivePlayback).toHaveBeenCalledTimes(1)
      expect(mocks.rememberSpotifyTransportProbe).not.toHaveBeenCalledWith('no-capability')
      expect(playbackSession.getSnapshot()).toMatchObject({ playing: false, capabilityTier: 'full', notice: null })
      expect(playbackSession.getSnapshot().external?.spotifyTrackId).toBe('track-x')
    })

    it('says it failed when the read shows nothing changed', async () => {
      await playbackSession.resolveCapability()
      await playingExternal()
      mocks.sendPlayerCommand.mockResolvedValue(RESTRICTED)

      await playbackSession.togglePlay()

      expect(playbackSession.getSnapshot()).toMatchObject({ playing: true, capabilityTier: 'full', notice: { reason: 'transient' } })
    })

    it.each([
      ['⏭', () => playbackSession.next()],
      ['seek', () => playbackSession.seekTo(1_000)],
    ])('%s reads again', async (_, press) => {
      await playingExternal()
      mocks.readLivePlayback.mockClear()
      mocks.readLivePlayback.mockResolvedValue(liveTrack('track-y'))
      mocks.sendPlayerCommand.mockResolvedValue(RESTRICTED)

      await press()
      await vi.advanceTimersByTimeAsync(1)

      expect(mocks.readLivePlayback).toHaveBeenCalledTimes(1)
      expect(playbackSession.getSnapshot().external?.spotifyTrackId).toBe('track-y')
    })
  })

  it('an empty device list does NOT clear it — nothing appeared', async () => {
    await playingExternal()
    mocks.sendPlayerCommand.mockResolvedValue({ ok: false, reason: 'no-active-device' })
    await playbackSession.togglePlay()
    expect(playbackSession.getSnapshot().noActiveDevice).toBe(true)

    mocks.listDevices.mockResolvedValue({ ok: true, devices: [] })
    await playbackSession.refreshDevices()
    expect(playbackSession.getSnapshot().noActiveDevice).toBe(true)
  })

  it('a live read that finds playback clears it, so recovery needs no explicit refresh', async () => {
    await playingExternal()
    mocks.sendPlayerCommand.mockResolvedValue({ ok: false, reason: 'no-active-device' })
    await playbackSession.togglePlay()
    expect(playbackSession.getSnapshot().noActiveDevice).toBe(true)

    mocks.readLivePlayback.mockResolvedValue(liveTrack('track-x'))
    await playbackSession.syncFromLive()
    await vi.advanceTimersByTimeAsync(1)
    expect(playbackSession.getSnapshot().noActiveDevice).toBe(false)
  })
})

describe('a press made during a press is remembered, not swallowed (E2, E3)', () => {
  it('⏭⏭ advances TWO rows — the second press is not lost to the first being busy', async () => {
    setQueue([row('a'), row('b'), row('c')])
    await startAt('a')

    // No await between them: this is the double-tap, and `sendPlayerCommand`/`play`
    // both carry the shipped ack→apply lag, so the second press genuinely lands
    // while the first is still in the air.
    const first = playbackSession.next()
    const second = playbackSession.next()
    await vi.advanceTimersByTimeAsync(PLAYBACK_LAG_MS * 4)
    await Promise.all([first, second])

    expect(playbackSession.getSnapshot().currentItemId).toBe('c')
  })

  it('a ⏭ remembered behind a command that stalled to its timeout is dropped, and says so', async () => {
    // The timed-out pause answers 8 s later; running the ⏭ then would skip a song
    // long after the press.
    setQueue([row('a'), row('b')])
    await startAt('a')
    mocks.play.mockClear()
    mocks.sendPlayerCommand.mockImplementation(() =>
      new Promise(resolve => window.setTimeout(() => resolve({ ok: false, reason: 'transient' }), 8_000)))

    const pause = playbackSession.togglePlay()
    await vi.advanceTimersByTimeAsync(1_000)
    await playbackSession.next()
    await vi.advanceTimersByTimeAsync(20_000)
    await pause

    expect(mocks.play).not.toHaveBeenCalled()
    expect(playbackSession.getSnapshot()).toMatchObject({ currentItemId: 'a', transportBusy: false, notice: { tone: 'error', reason: 'transient' } })
  })

  it('a volume drag issues the FIRST and the LAST value, and nothing in between', async () => {
    await playbackSession.resolveCapability()
    // The stub has to LAG. An instant resolve erases the very window the coalescer
    // exists for and the test would pass against the shipped `if (modeBusy) return`.
    mocks.sendPlaybackMode.mockImplementation(() =>
      new Promise(resolve => window.setTimeout(() => resolve({ ok: true }), PLAYBACK_LAG_MS)))

    const drag = [10, 25, 40, 55, 70].map(percent => playbackSession.setMode({ kind: 'volume', percent }))
    await vi.advanceTimersByTimeAsync(PLAYBACK_LAG_MS * 4)
    await Promise.all(drag)

    expect(mocks.sendPlaybackMode.mock.calls.map(c => c[0].percent)).toEqual([10, 70])
    // And the session's own value is where the member left the slider, not where
    // the race happened to stop.
    expect(playbackSession.getSnapshot().volumePercent).toBe(70)
  })

  describe('the volume thumb during a drag', () => {
    const volume = () => playbackSession.getSnapshot().volumePercent
    async function drag(...outcomes: Array<{ ok: boolean, reason?: string }>): Promise<Array<number | null>> {
      mocks.readLivePlayback.mockResolvedValue({ ...liveTrack('track-x'), readAtMs: performance.now(), volumePercent: 60 })
      await playbackSession.syncFromLive()
      for (const outcome of outcomes) {
        mocks.sendPlaybackMode.mockImplementationOnce(() =>
          new Promise(resolve => window.setTimeout(() => resolve(outcome), PLAYBACK_LAG_MS)))
      }
      const seen: Array<number | null> = []
      for (const percent of [50, 40, 30]) {
        void playbackSession.setMode({ kind: 'volume', percent })
        await vi.advanceTimersByTimeAsync(100)
        seen.push(volume())
      }
      await vi.advanceTimersByTimeAsync(PLAYBACK_LAG_MS * 3)
      return seen
    }

    it('stays where it was dragged while the first value is still being sent', async () => {
      expect(await drag({ ok: true }, { ok: true })).toEqual([50, 40, 30])
      expect(volume()).toBe(30)
    })

    it('goes back to the last volume the device really had when it refuses', async () => {
      await drag({ ok: false, reason: 'unsupported-on-device' }, { ok: false, reason: 'unsupported-on-device' })
      expect(volume()).toBe(60)
      await drag({ ok: true }, { ok: false, reason: 'no-active-device' })
      expect(volume()).toBe(50)
    })

    it('goes back when both values fail and the read between them is out of date', async () => {
      const failure = { ok: false, reason: 'transient' }
      const dragging = drag(failure, failure)
      await vi.advanceTimersByTimeAsync(0)
      mocks.readLivePlayback.mockImplementation(() => new Promise(resolve =>
        window.setTimeout(() => resolve({ ...liveTrack('track-x'), readAtMs: performance.now(), volumePercent: 60 }), PLAYBACK_LAG_MS * 2)))
      await dragging
      await vi.advanceTimersByTimeAsync(PLAYBACK_LAG_MS * 3)
      expect(volume()).toBe(60)
    })
  })

  it('coalesces per command family, so a drag cannot swallow a shuffle toggle', async () => {
    mocks.sendPlaybackMode.mockImplementation(() =>
      new Promise(resolve => window.setTimeout(() => resolve({ ok: true }), PLAYBACK_LAG_MS)))

    const pending = [
      playbackSession.setMode({ kind: 'volume', percent: 10 }),
      playbackSession.setMode({ kind: 'volume', percent: 90 }),
      playbackSession.setMode({ kind: 'shuffle', on: true }),
    ]
    await vi.advanceTimersByTimeAsync(PLAYBACK_LAG_MS * 4)
    await Promise.all(pending)

    expect(mocks.sendPlaybackMode.mock.calls.map(c => c[0].kind).filter(k => k === 'shuffle')).toEqual(['shuffle'])
    expect(playbackSession.getSnapshot().shuffle).toBe(true)
    expect(playbackSession.getSnapshot().volumePercent).toBe(90)
  })

  it('reports transportBusy, not busy, so the surfaces keep the controls pressable', async () => {
    setQueue([row('a')])
    await startAt('a')

    const pending = playbackSession.togglePlay()
    await flushPlaybackStart()
    const during = playbackSession.getSnapshot()
    expect(during.transportBusy).toBe(true)
    expect(during.busy).toBe(false)

    await vi.advanceTimersByTimeAsync(PLAYBACK_LAG_MS * 2)
    await pending
    expect(playbackSession.getSnapshot().transportBusy).toBe(false)
  })
})

describe('step 3 defects review found in the first commit', () => {
  async function playingExternal(): Promise<void> {
    mocks.readLivePlayback.mockResolvedValue(liveTrack('track-x'))
    await playbackSession.syncFromLive()
    await vi.advanceTimersByTimeAsync(1)
  }

  it('a mode 404 rolls back ONLY its own field, not a sibling that landed meanwhile', async () => {
    // Safe while one `modeBusy` serialized every mode; not safe once the three
    // became separate coalescer keys and genuinely OVERLAP.
    //
    // The interleaving is the whole test — a first attempt that ran the two
    // commands back to back survived a mutant that restored all three fields,
    // because the sibling had not changed during the flight and the blanket
    // restore wrote the same value back.
    await playingExternal()
    mocks.sendPlaybackMode.mockResolvedValue({ ok: true })
    await playbackSession.setMode({ kind: 'shuffle', on: false })
    expect(playbackSession.getSnapshot().shuffle).toBe(false)

    // Volume goes out and HANGS.
    let failVolume!: () => void
    mocks.sendPlaybackMode.mockImplementationOnce(() => new Promise((resolve) => {
      failVolume = () => resolve({ ok: false, reason: 'no-active-device' })
    }))
    const volume = playbackSession.setMode({ kind: 'volume', percent: 80 })
    await flushPlaybackStart()

    // Shuffle goes out on its own key, and SUCCEEDS, while volume is still in air.
    mocks.sendPlaybackMode.mockResolvedValue({ ok: true })
    await playbackSession.setMode({ kind: 'shuffle', on: true })
    expect(playbackSession.getSnapshot().shuffle).toBe(true)

    failVolume()
    await volume
    await vi.advanceTimersByTimeAsync(1)

    const after = playbackSession.getSnapshot()
    expect(after.volumePercent).toBeNull()   // rolled back — this command failed
    expect(after.shuffle).toBe(true)         // Spotify has it ON; do not undo it
  })

  it('a seek still refuses while a play that cannot coalesce is in flight', async () => {
    // `seekTo`'s `if (current.busy)` WAS the guard for a lyric line tap, which has
    // no busy check of its own. Dropping it let a tap seek into a `playAt` still
    // in flight, against a track about to be replaced.
    setQueue([row('a'), row('b')])
    await startAt('a')
    mocks.sendPlayerCommand.mockClear()

    const pending = playbackSession.playAt('b')
    await flushPlaybackStart()
    expect(playbackSession.getSnapshot().busy).toBe(true)

    expect(await playbackSession.seekTo(30_000)).toBeNull()
    expect(mocks.sendPlayerCommand).not.toHaveBeenCalled()

    await finishPlayback(pending)
  })

  it('clears the "no device" sentence when the device comes back, not just the flag', async () => {
    await playingExternal()
    mocks.sendPlayerCommand.mockResolvedValue({ ok: false, reason: 'no-active-device' })
    await playbackSession.togglePlay()
    expect(playbackSession.getSnapshot().notice?.reason).toBe('no-active-device')

    mocks.listDevices.mockResolvedValue({ ok: true, devices: [{ id: 'dev-1', name: 'Phone', isActive: true, isInPage: false }] })
    await playbackSession.refreshDevices()

    const after = playbackSession.getSnapshot()
    expect(after.noActiveDevice).toBe(false)
    // Re-enabling the transport under an alert still saying there is no device is
    // the recovery working and the UI denying it.
    expect(after.notice).toBeNull()
  })

  it('a mirror asks the OWNER to re-find devices rather than clearing its own copy', async () => {
    // `noActiveDevice` is broadcast owner→mirror and a non-owner's patch is not
    // broadcast back, so a mirror clearing it locally is overwritten by the
    // owner's next patch and the owner never learns a device appeared.
    setOwnership({ isOwner: false, ownerTabId: 'other-tab', ownerPresent: true })
    mocks.ownershipPost.mockClear()
    mocks.listDevices.mockResolvedValue({ ok: true, devices: [{ id: 'dev-1', name: 'Phone', isActive: true, isInPage: false }] })

    await playbackSession.refreshDevices()

    expect(mocks.ownershipPost).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'command', cmd: { kind: 'refresh-devices' } }),
    )
  })
})

describe('the account boundary (FIX-auth-identity-lifecycle Step 1)', () => {
  /** What another tab's account change looks like from inside this one. */
  function accountChangedTo(sub: string | null): void {
    const key = 'id_token'
    const oldValue = localStorage.getItem(key)
    const newValue = sub === null ? null : `header.${btoa(JSON.stringify({ sub }))}.signature`
    if (newValue === null)
      localStorage.removeItem(key)
    else localStorage.setItem(key, newValue)
    window.dispatchEvent(new StorageEvent('storage', { key, oldValue, newValue }))
  }

  afterEach(() => {
    localStorage.removeItem('id_token')
    sessionStorage.removeItem('np-spotify-reconnect')
  })

  it('drops what the previous account was playing when the account changes in another tab', async () => {
    // The session is a module singleton behind a `transition:persist`ed layout, so an
    // account change reaches it as a storage event and nothing else. Without this it
    // keeps showing — and keeps letting the new account command — A's playback.
    setQueue([row('a')])
    await startAt('a')
    expect(playbackSession.getSnapshot().currentItemId).toBe('a')

    accountChangedTo('user-b')

    expect(playbackSession.getSnapshot().currentItemId).toBeNull()
    expect(playbackSession.getSnapshot().playing).toBe(false)
  })

  it('resets on logout as well as on a switch', async () => {
    setQueue([row('a')])
    await startAt('a')
    accountChangedTo('user-b')
    setQueue([row('a')])
    await startAt('a')

    accountChangedTo(null)

    expect(playbackSession.getSnapshot().currentItemId).toBeNull()
  })

  it('clears the Spotify reconnect hint, which is a per-account answer', async () => {
    // Carrying account A's "yes, resume the in-page player" into account B makes B's
    // first page load attempt a device handoff it never asked for.
    sessionStorage.setItem('np-spotify-reconnect', '1')

    accountChangedTo('user-b')

    expect(sessionStorage.getItem('np-spotify-reconnect')).toBeNull()
  })

  it('leaves the session alone when the account has not changed', async () => {
    // The control: a session that reset on any storage event would stop playback
    // every time an unrelated preference was written in another tab.
    setQueue([row('a')])
    await startAt('a')

    const key = 'pb:design'
    localStorage.setItem(key, '{"order":"name"}')
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: '{"order":"name"}' }))

    expect(playbackSession.getSnapshot().currentItemId).toBe('a')
  })
})

describe('entry and return synchronization', () => {
  it('coalesces overlapping entry reads without issuing playback or device commands', async () => {
    let resolve!: (value: ReturnType<typeof liveTrack>) => void
    mocks.readLivePlayback.mockReturnValueOnce(new Promise((done) => {
      resolve = done
    }))
    const first = playbackSession.syncFromLive()
    const second = playbackSession.syncFromLive()
    expect(first).toBe(second)
    expect(mocks.readLivePlayback).toHaveBeenCalledOnce()
    expect(mocks.prefetchUris).toHaveBeenCalledOnce()
    resolve(liveTrack('entry', 'paused'))
    await first
    expect(playbackSession.getSnapshot()).toMatchObject({ external: { spotifyTrackId: 'entry' }, playing: false })
    expect(mocks.play).not.toHaveBeenCalled()
    expect(mocks.sendPlayerCommand).not.toHaveBeenCalled()
    expect(mocks.transferPlayback).not.toHaveBeenCalled()
    expect(mocks.ensureOwner).not.toHaveBeenCalled()
  })

  it('requests the existing owner snapshot instead of reading or taking the device', async () => {
    setOwnership({ isOwner: false, ownerPresent: true, ownerTabId: 'peer' })
    mocks.ownershipPost.mockClear()
    await playbackSession.syncFromLive()
    expect(mocks.readLivePlayback).not.toHaveBeenCalled()
    expect(mocks.prefetchUris).not.toHaveBeenCalled()
    expect(mocks.ownershipPost).toHaveBeenCalledWith({ type: 'sync-request' })
    expect(mocks.ensureOwner).not.toHaveBeenCalled()
    expect(mocks.transferPlayback).not.toHaveBeenCalled()
  })

  it('rejects an older entry read delayed by URI prefetch after a fresh transport echo', async () => {
    let finishPrefetch!: () => void
    mocks.prefetchUris.mockReturnValueOnce(new Promise<void>((done) => {
      finishPrefetch = done
    }))
    mocks.readLivePlayback.mockResolvedValueOnce(liveTrack('old')).mockResolvedValueOnce(liveTrack('new'))
    const old = playbackSession.syncFromLive()
    await flushPlaybackStart()
    window.dispatchEvent(new Event(MYBLOG_PLAYBACK_CHANGED))
    await flushPlaybackStart()
    finishPrefetch()
    await old
    expect(playbackSession.getSnapshot().external?.spotifyTrackId).toBe('new')
  })

  it('rejects a read from an account that has been reset', async () => {
    let resolve!: (value: ReturnType<typeof liveTrack>) => void
    mocks.readLivePlayback.mockReturnValueOnce(new Promise((done) => {
      resolve = done
    }))
    const old = playbackSession.syncFromLive()
    playbackSession.__reset()
    resolve(liveTrack('previous-account'))
    await old
    expect(playbackSession.getSnapshot().external).toBeNull()
    expect(mocks.getTrackLiked).not.toHaveBeenCalled()
  })

  it('rejects a read if another tab acquired ownership while it was pending', async () => {
    let resolve!: (value: ReturnType<typeof liveTrack>) => void
    mocks.readLivePlayback.mockReturnValueOnce(new Promise((done) => {
      resolve = done
    }))
    const old = playbackSession.syncFromLive()
    setOwnership({ isOwner: false, ownerPresent: true, ownerTabId: 'peer' })
    resolve(liveTrack('obsolete'))
    await old
    expect(playbackSession.getSnapshot().external).toBeNull()
  })
})

// OPS-project-stabilization Step 2A (finding B) — the lyrics viewer's own read goes
// THROUGH the session, so the song it sees is the song every surface sees.
describe('observeLive — a surface reading through the session', () => {
  it('adopts what it read, so the session names the new song too', async () => {
    setQueue([])
    mocks.readLivePlayback.mockResolvedValue(liveTrack('SPOT-B'))

    const o = await playbackSession.observeLive()

    expect(o).toEqual({ k: 'adopted', live: expect.objectContaining({ trackId: 'SPOT-B' }) })
    expect(playbackSession.currentSpotifyTrackId()).toBe('SPOT-B')
    expect(mocks.readLivePlayback).toHaveBeenCalledTimes(1)
  })

  // Review 2026-09-30: posting a sync request here bought one OWNER read per viewer
  // read — four extra per end burst. The viewer forwards one only on disagreement.
  it('does not adopt in a mirror tab, and does not wake the owner on its own', async () => {
    setOwnership({ isOwner: false, ownerTabId: 'other-tab', ownerPresent: true })
    // Becoming a mirror posts its own sync request; that is ownership, not this read.
    mocks.ownershipPost.mockClear()
    mocks.readLivePlayback.mockResolvedValue(liveTrack('SPOT-B'))

    const o = await playbackSession.observeLive()

    expect(o).toEqual({ k: 'mirror' })
    expect(mocks.readLivePlayback).not.toHaveBeenCalled()
    expect(mocks.ownershipPost).not.toHaveBeenCalledWith({ type: 'sync-request' })
  })

  // Review 2026-09-30: a ↻ inside a ⏭'s ack→apply window read the song being left,
  // adopted it into the session, and bumped the generation that discards the
  // command's own confirmation read. While the session is settling, it answers.
  it('does not read while a command is still settling', async () => {
    setQueue([])
    mocks.readLivePlayback.mockResolvedValue(liveTrack('SPOT-X'))
    await playbackSession.syncFromLive()
    mocks.readLivePlayback.mockClear()

    const skipping = playbackSession.next()
    await flushPlaybackStart()
    expect(playbackSession.getSnapshot().transportBusy).toBe(true)

    expect(await playbackSession.observeLive()).toEqual({ k: 'superseded' })
    expect(mocks.readLivePlayback).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(PLAYBACK_LAG_MS)
    await skipping
  })

  it('reports `superseded` when a newer local write lands while the read is in flight', async () => {
    setQueue([row('a')])
    mocks.cachedUri.mockImplementation((t: string) => (t === 'track-a' ? 'spotify:track:SPOT-A' : null))
    await startAt('a')
    let resolveRead!: (v: unknown) => void
    mocks.readLivePlayback.mockReturnValue(new Promise((resolve) => {
      resolveRead = resolve
    }))
    const observing = playbackSession.observeLive()

    await finishPlayback(playbackSession.togglePlay())
    resolveRead(liveTrack('SPOT-OLD'))

    expect(await observing).toEqual({ k: 'superseded' })
    expect(playbackSession.getSnapshot().currentItemId).toBe('a')
  })
})

// Review 2026-09-30 (blocker): the session's boundary burst settled on `idle`. Connect
// reports a transitional idle between two tracks, so the burst stopped while B was
// about to start — and a lyrics viewer that deferred to it was left on A.
describe('the boundary burst does not settle on idle', () => {
  function answer(...reads: Array<() => unknown>): void {
    let i = 0
    mocks.readLivePlayback.mockImplementation(async () => {
      const r = reads[Math.min(i, reads.length - 1)]
      i += 1
      return r()
    })
  }

  it('asks again through a transitional idle and lands on the next song', async () => {
    mocks.cachedUri.mockImplementation((trackId: string) => `spotify:track:${trackId}`)
    setQueue([row('a'), row('b')])
    await startAt('a')
    mocks.readLivePlayback.mockClear()
    answer(
      () => ({ state: 'idle' }),
      () => ({ ...liveTrack('track-b'), progressMs: 900, readAtMs: performance.now() }),
    )

    await vi.advanceTimersByTimeAsync(180_000 + 1_500 + 100 + 600)

    expect(mocks.readLivePlayback).toHaveBeenCalledTimes(2)
    expect(playbackSession.getSnapshot().currentItemId).toBe('b')
    expect(playbackSession.getSnapshot().playing).toBe(true)
  })

  it('treats an idle that outlasts the budget as the genuine stop, and stops asking', async () => {
    mocks.cachedUri.mockImplementation((trackId: string) => `spotify:track:${trackId}`)
    setQueue([row('a')])
    await startAt('a')
    mocks.readLivePlayback.mockClear()
    answer(() => ({ state: 'idle' }))

    await vi.advanceTimersByTimeAsync(180_000 + 1_500 + 100 + 60_000)

    expect(mocks.readLivePlayback).toHaveBeenCalledTimes(4)
    expect(playbackSession.getSnapshot().playing).toBe(false)
    expect(playbackSession.currentSpotifyTrackId()).toBeNull()
    expect(playbackSession.boundaryConfirmationPending()).toBe(false)
  })
})

describe('boundaryConfirmationPending', () => {
  it('stays true across the gap where the timer has fired and the burst read is in flight', async () => {
    mocks.cachedUri.mockImplementation((trackId: string) => `spotify:track:${trackId}`)
    setQueue([row('a'), row('b')])
    expect(playbackSession.boundaryConfirmationPending()).toBe(false)

    await startAt('a')
    expect(playbackSession.boundaryConfirmationPending()).toBe(true)

    // The burst's first read is held open: the boundary timer has already been
    // spent, so only the burst itself can answer "someone is confirming this end".
    // This is the instant the lyrics viewer's own end timer fires.
    let resolveRead!: (v: unknown) => void
    mocks.readLivePlayback.mockReturnValue(new Promise((resolve) => {
      resolveRead = resolve
    }))
    await vi.advanceTimersByTimeAsync(180_000 + 1_500 + 100)
    expect(mocks.readLivePlayback).toHaveBeenCalledTimes(1)
    expect(playbackSession.boundaryConfirmationPending()).toBe(true)

    resolveRead({ ...liveTrack('track-b'), progressMs: 900, readAtMs: performance.now() })
    await vi.advanceTimersByTimeAsync(0)
    expect(playbackSession.getSnapshot().currentItemId).toBe('b')

    playbackSession.__reset()
    expect(playbackSession.boundaryConfirmationPending()).toBe(false)
  })
})

// OPS-project-stabilization Step 2A, finding A — music already playing on a phone
// when the member opens the home page. No tab owns playback, nothing was started
// from this site (`rung: null`), and the first read may fail.
describe('home entry discovery', () => {
  const ON_PHONE = 'track-phone'
  const UNAVAILABLE = { state: 'unavailable', retryable: true } as const

  function ownerless(): void {
    setOwnership({ isOwner: false, ownerTabId: null, ownerPresent: false })
  }

  /** `readLivePlayback()` results in order, each stamped with the current instant. */
  function reads(...answers: Array<Record<string, unknown>>): void {
    let i = 0
    mocks.readLivePlayback.mockImplementation(async () => {
      const r = answers[Math.min(i, answers.length - 1)]
      i += 1
      return 'trackId' in r ? { ...r, readAtMs: performance.now() } : r
    })
  }

  /**
   * A tab promoted from mirror: its cache is cold, and the queue-wide prefetch has
   * every row's resolve IN FLIGHT and slow. Like the real `prefetchUris`, a second
   * prefetch of an in-flight id returns at once without warming anything — only a
   * `resolveUri` that joins the in-flight request waits for the answer.
   */
  function coldPromotedTab(warm: Set<string>): void {
    mocks.prefetchUris.mockImplementation(() => Promise.resolve())
    mocks.resolveUri.mockImplementation(async (trackId: string) => {
      warm.add(trackId)
      return `spotify:track:${trackId}`
    })
  }

  function onPhone(trackId: string, progressMs: number) {
    return { ...liveTrack(trackId), progressMs, durationMs: 30_000 }
  }

  describe('the end of an adopted external song is confirmed (A3)', () => {
    it('moves to the next song in a tab that does not own playback', async () => {
      ownerless()
      reads(onPhone(ON_PHONE, 20_000), onPhone(ON_PHONE, 30_000), onPhone('track-next', 600))
      await playbackSession.syncFromLive()
      expect(playbackSession.getSnapshot().external?.spotifyTrackId).toBe(ON_PHONE)
      expect(playbackSession.getSnapshot().rung).toBeNull()

      // 10 s left, the 1.5 s buffer, then the burst's first stale answer and one gap.
      await vi.advanceTimersByTimeAsync(10_000 + 1_500 + 600)

      expect(playbackSession.getSnapshot().external?.spotifyTrackId).toBe('track-next')
      expect(mocks.readLivePlayback).toHaveBeenCalledTimes(3)
    })

    it('arms nothing in a mirror — the owner reads for everyone', async () => {
      ownerless()
      reads(onPhone(ON_PHONE, 20_000))
      await playbackSession.syncFromLive()
      setOwnership({ ownerTabId: 'other-tab', ownerPresent: true })

      expect(playbackSession.boundaryConfirmationPending()).toBe(false)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(mocks.readLivePlayback).toHaveBeenCalledTimes(1)
    })

    it('re-arms when the owner tab goes away', async () => {
      ownerless()
      reads(onPhone(ON_PHONE, 20_000))
      await playbackSession.syncFromLive()
      setOwnership({ ownerTabId: 'other-tab', ownerPresent: true })
      setOwnership({ ownerTabId: null, ownerPresent: false })
      expect(playbackSession.boundaryConfirmationPending()).toBe(true)
    })

    it('leaves the read to a visible tab when no tab owns playback', async () => {
      ownerless()
      reads(onPhone(ON_PHONE, 20_000), onPhone('track-next', 600))
      await playbackSession.syncFromLive()
      const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
      try {
        await vi.advanceTimersByTimeAsync(60_000)
        expect(mocks.readLivePlayback).toHaveBeenCalledTimes(1)
      }
      finally {
        visibility.mockRestore()
      }
    })

    it('confirms the end once playback has moved from this tab to the phone', async () => {
      // `rung` still says in-page — it remembers the last play this site started —
      // but the adopted device is the phone, and no SDK event will report its end.
      mocks.inPageDeviceId = 'this-tab'
      nextPlayOutcome = IN_PAGE_OK
      setQueue([row('a')])
      await startAt('a')
      reads({ ...onPhone(ON_PHONE, 5_000), deviceId: 'phone' })
      await playbackSession.syncFromLive()
      expect(playbackSession.getSnapshot().rung).toBe('in-page')
      expect(playbackSession.boundaryConfirmationPending()).toBe(true)
    })

    it('tells the player where the adopted song sounds, so commands follow it', async () => {
      ownerless()
      reads({ ...onPhone(ON_PHONE, 5_000), deviceId: 'phone' })
      await playbackSession.syncFromLive()
      expect(mocks.noteActiveDevice).toHaveBeenLastCalledWith('phone')
    })

    it('leaves the end to the SDK while the adopted device is this tab', async () => {
      mocks.inPageDeviceId = 'this-tab'
      ownerless()
      reads({ ...onPhone(ON_PHONE, 5_000), deviceId: 'this-tab' })
      await playbackSession.syncFromLive()
      expect(playbackSession.boundaryConfirmationPending()).toBe(false)
    })

    it('removes the finished queue row in a tab promoted from mirror with a cold cache', async () => {
      // The tab knew row `a` from the owner's broadcast and never warmed its uri.
      // Without that uri the completion delete (T2) cannot recognise `a` as the song
      // that finished, so `a` would outlive its own playback.
      setQueue([row('a'), row('b')])
      await startAt('a')
      const warm = new Set<string>()
      mocks.cachedUri.mockImplementation((trackId: string) => (warm.has(trackId) ? `spotify:track:${trackId}` : undefined))
      coldPromotedTab(warm)
      reads({ ...liveTrack('track-a'), progressMs: 180_000, durationMs: 180_000 }, { ...liveTrack('track-b'), progressMs: 900, durationMs: 180_000 })
      await vi.advanceTimersByTimeAsync(180_000 + 1_500 + 600)

      expect(mocks.deleteBucketItem).toHaveBeenCalledWith('playback-bucket', 'a')
      expect(queueIds()).toEqual(['b'])
    })

    it('removes the finished row on a return read too, not only at a boundary', async () => {
      // The song ended while this ownerless tab was hidden (no boundary read), and
      // its cache is cold. The read on return must still recognise `a` as finished.
      setQueue([row('a'), row('b')])
      await startAt('a')
      ownerless()
      const warm = new Set<string>()
      mocks.cachedUri.mockImplementation((trackId: string) => (warm.has(trackId) ? `spotify:track:${trackId}` : undefined))
      coldPromotedTab(warm)
      const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
      await vi.advanceTimersByTimeAsync(200_000)
      visibility.mockRestore()
      reads({ ...liveTrack('track-b'), progressMs: 20_000, durationMs: 180_000 })

      await playbackSession.syncFromLive()

      expect(mocks.deleteBucketItem).toHaveBeenCalledWith('playback-bucket', 'a')
      expect(queueIds()).toEqual(['b'])
    })

    it('does not let a stalled resolve route hold up asking Spotify', async () => {
      setQueue([row('a')])
      await startAt('a')
      mocks.cachedUri.mockImplementation(() => undefined)
      mocks.resolveUri.mockImplementation(() => new Promise(() => {}))
      mocks.readLivePlayback.mockClear()
      reads(onPhone(ON_PHONE, 1_000))

      const pending = playbackSession.syncFromLive()
      await vi.advanceTimersByTimeAsync(999)
      expect(mocks.readLivePlayback).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      await pending
      expect(mocks.readLivePlayback).toHaveBeenCalledOnce()
      expect(playbackSession.getSnapshot().external?.spotifyTrackId).toBe(ON_PHONE)
    })

    it('still leaves an in-page device to its own push signal', async () => {
      nextPlayOutcome = IN_PAGE_OK
      setQueue([row('a')])
      await startAt('a')
      expect(playbackSession.getSnapshot().rung).toBe('in-page')
      expect(playbackSession.boundaryConfirmationPending()).toBe(false)
    })
  })

  describe('the current song does not wait for the queue (A4)', () => {
    it('shows the song as soon as the read lands, then matches its queue row when the cache warms', async () => {
      ownerless()
      setQueue([row('a')])
      let warm = false
      let finishPrefetch!: () => void
      mocks.prefetchUris.mockReturnValue(new Promise<void>((resolve) => {
        finishPrefetch = () => {
          warm = true
          resolve()
        }
      }))
      mocks.cachedUri.mockImplementation((trackId: string) => (warm ? `spotify:track:${trackId}` : undefined))
      reads(onPhone('track-a', 5_000))

      // The sync itself — and anyone deduped onto it — is released by the read,
      // not held for the queue's URIs.
      await playbackSession.syncFromLive()
      expect(playbackSession.getSnapshot().external?.spotifyTrackId).toBe('track-a')
      expect(playbackSession.getSnapshot().currentItemId).toBeNull()

      finishPrefetch()
      await vi.waitFor(() => expect(playbackSession.getSnapshot().currentItemId).toBe('a'))
      expect(playbackSession.getSnapshot().external).toBeNull()
      expect(mocks.readLivePlayback).toHaveBeenCalledOnce()
    })

    it('does not re-label a song a newer read has already replaced', async () => {
      ownerless()
      setQueue([row('a')])
      let warm = false
      let finishPrefetch!: () => void
      mocks.prefetchUris.mockReturnValueOnce(new Promise<void>((resolve) => {
        finishPrefetch = () => {
          warm = true
          resolve()
        }
      }))
      mocks.cachedUri.mockImplementation((trackId: string) => (warm ? `spotify:track:${trackId}` : undefined))
      reads(onPhone('track-a', 5_000), onPhone('track-z', 1_000))

      await playbackSession.syncFromLive()
      expect(playbackSession.getSnapshot().external?.spotifyTrackId).toBe('track-a')
      // A newer adoption — the transport echo — names a different song.
      window.dispatchEvent(new CustomEvent(MYBLOG_PLAYBACK_CHANGED))
      await vi.waitFor(() => expect(playbackSession.getSnapshot().external?.spotifyTrackId).toBe('track-z'))

      finishPrefetch()
      await vi.advanceTimersByTimeAsync(0)
      expect(playbackSession.getSnapshot().currentItemId).toBeNull()
      expect(playbackSession.getSnapshot().external?.spotifyTrackId).toBe('track-z')
    })
  })

  describe('a failed first read recovers on the same page, within a budget (A2)', () => {
    it('finds the song once the provider recovers, without a reload or a focus change', async () => {
      ownerless()
      reads(UNAVAILABLE, onPhone(ON_PHONE, 5_000))
      await playbackSession.syncFromLive()
      expect(playbackSession.getSnapshot().external).toBeNull()

      await vi.advanceTimersByTimeAsync(2_000)

      expect(playbackSession.getSnapshot().external?.spotifyTrackId).toBe(ON_PHONE)
      expect(playbackSession.getSnapshot().discoveryFailed).toBe(false)
      expect(mocks.readLivePlayback).toHaveBeenCalledTimes(2)
    })

    it('stops after the budget, says so, and asks no more', async () => {
      ownerless()
      reads(UNAVAILABLE)
      await playbackSession.syncFromLive()

      await vi.advanceTimersByTimeAsync(2_000 + 5_000 + 15_000)
      expect(mocks.readLivePlayback).toHaveBeenCalledTimes(4)
      expect(playbackSession.getSnapshot().discoveryFailed).toBe(true)

      await vi.advanceTimersByTimeAsync(10 * 60_000)
      expect(mocks.readLivePlayback).toHaveBeenCalledTimes(4)
    })

    it('starts a fresh budget from the next lifecycle read, and clears the failure on an answer', async () => {
      ownerless()
      reads(UNAVAILABLE)
      await playbackSession.syncFromLive()
      await vi.advanceTimersByTimeAsync(22_000)
      expect(playbackSession.getSnapshot().discoveryFailed).toBe(true)

      reads({ state: 'idle' })
      await playbackSession.syncFromLive()
      expect(playbackSession.getSnapshot().discoveryFailed).toBe(false)
    })

    it.each([
      ['an answer that nothing is playing', { state: 'idle' }],
      ['a failure asking again cannot fix', { state: 'unavailable' }],
    ])('does not retry after %s', async (_label, answer) => {
      ownerless()
      reads(answer)
      await playbackSession.syncFromLive()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(mocks.readLivePlayback).toHaveBeenCalledOnce()
      expect(playbackSession.getSnapshot().discoveryFailed).toBe(false)
    })

    it('does not retry while a song is already known — a failure keeps it', async () => {
      ownerless()
      reads(onPhone(ON_PHONE, 1_000), UNAVAILABLE)
      await playbackSession.syncFromLive()
      await playbackSession.syncFromLive()
      // Well short of the song's end, so only a retry could read again.
      await vi.advanceTimersByTimeAsync(20_000)
      expect(mocks.readLivePlayback).toHaveBeenCalledTimes(2)
      expect(playbackSession.getSnapshot().external?.spotifyTrackId).toBe(ON_PHONE)
    })

    it('spends no retry on a hidden page', async () => {
      ownerless()
      reads(UNAVAILABLE)
      await playbackSession.syncFromLive()
      const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
      try {
        await vi.advanceTimersByTimeAsync(60_000)
        expect(mocks.readLivePlayback).toHaveBeenCalledOnce()
      }
      finally {
        visibility.mockRestore()
      }
    })

    it('takes the failure down when another tab becomes the owner', async () => {
      ownerless()
      reads(UNAVAILABLE)
      await playbackSession.syncFromLive()
      await vi.advanceTimersByTimeAsync(22_000)
      expect(playbackSession.getSnapshot().discoveryFailed).toBe(true)
      setOwnership({ ownerTabId: 'other-tab', ownerPresent: true })
      expect(playbackSession.getSnapshot().discoveryFailed).toBe(false)
    })

    it('drops a pending retry at the account boundary', async () => {
      ownerless()
      reads(UNAVAILABLE)
      await playbackSession.syncFromLive()
      playbackSession.__reset()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(mocks.readLivePlayback).toHaveBeenCalledOnce()
    })
  })
})

describe('external watch (OPS-project-stabilization Step 2A, OQ2)', () => {
  const TEN_S = EXTERNAL_WATCH_INTERVAL_MS
  /** What the phone is doing. Reads report it as of the instant they are made. */
  let phone: { trackId: string, baseMs: number, sinceMs: number, playing: boolean, deviceId: string | null, durationMs: number }
  let answer: (() => Record<string, unknown>) | null
  let release: (() => void) | null

  function phoneRead(): Record<string, unknown> {
    const now = performance.now()
    return {
      ...liveTrack(phone.trackId, phone.playing ? 'playing' : 'paused'),
      progressMs: phone.playing ? phone.baseMs + (now - phone.sinceMs) : phone.baseMs,
      readAtMs: now,
      durationMs: phone.durationMs,
      deviceId: phone.deviceId,
    }
  }
  function onPhone(next: Partial<typeof phone>): void {
    phone = { ...phone, sinceMs: performance.now(), ...next }
  }
  function ownerless(): void {
    setOwnership({ isOwner: false, ownerTabId: null, ownerPresent: false })
  }
  function watch(): void {
    release = playbackSession.watchExternalPlayback()
  }
  function reads(): number {
    return mocks.readLivePlayback.mock.calls.length
  }
  /** Home entry while the phone plays, with the lyrics viewer open. */
  async function watching(): Promise<void> {
    ownerless()
    await playbackSession.syncFromLive()
    watch()
    mocks.readLivePlayback.mockClear()
  }

  beforeEach(() => {
    phone = { trackId: 'track-a', baseMs: 20_000, sinceMs: performance.now(), playing: true, deviceId: 'phone', durationMs: 600_000 }
    answer = null
    release = null
    mocks.readLivePlayback.mockImplementation(async () => answer ? answer() : phoneRead())
  })
  afterEach(() => {
    release?.()
  })

  it('reads nothing between events when no surface asked for it', async () => {
    ownerless()
    await playbackSession.syncFromLive()
    mocks.readLivePlayback.mockClear()

    await vi.advanceTimersByTimeAsync(60_000)

    expect(reads()).toBe(0)
  })

  it('reads once per interval, and an agreeing read changes nothing', async () => {
    await watching()
    const before = playbackSession.getSnapshot()

    await vi.advanceTimersByTimeAsync(TEN_S - 1)
    expect(reads()).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(reads()).toBe(1)
    await vi.advanceTimersByTimeAsync(2 * TEN_S)

    expect(reads()).toBe(3)
    // Same object: no patch, so no re-anchor and no re-render anywhere.
    expect(playbackSession.getSnapshot()).toBe(before)
  })

  // Owner decision 2026-10-06: the global bar asks too, so "bar + viewer" is the
  // ordinary case. Two surfaces share one timer, and closing one keeps the other's.
  it('shares one timer between two surfaces, and keeps reading when one releases', async () => {
    await watching()
    const second = playbackSession.watchExternalPlayback()

    await vi.advanceTimersByTimeAsync(3 * TEN_S)
    expect(reads()).toBe(3)

    second()
    await vi.advanceTimersByTimeAsync(2 * TEN_S)
    expect(reads()).toBe(5)

    release?.()
    release = null
    await vi.advanceTimersByTimeAsync(3 * TEN_S)
    expect(reads()).toBe(5)
  })

  it('finds a skip made on the phone within one interval, with the read that saw it', async () => {
    await watching()
    await vi.advanceTimersByTimeAsync(3_000)
    onPhone({ trackId: 'track-b', baseMs: 0 })

    await vi.advanceTimersByTimeAsync(TEN_S - 3_000)

    expect(playbackSession.getSnapshot().external?.spotifyTrackId).toBe('track-b')
    expect(playbackSession.getSnapshot().anchor?.ms).toBe(7_000)
    expect(reads()).toBe(1)
  })

  it('finds a skip even when the new song sits at the position the old one would have', async () => {
    await watching()
    await vi.advanceTimersByTimeAsync(TEN_S - 1)
    onPhone({ trackId: 'track-b', baseMs: 20_000 + TEN_S - 1 })

    await vi.advanceTimersByTimeAsync(1)

    expect(playbackSession.getSnapshot().external?.spotifyTrackId).toBe('track-b')
  })

  it('keeps watching the new song', async () => {
    await watching()
    onPhone({ trackId: 'track-b', baseMs: 0 })
    await vi.advanceTimersByTimeAsync(TEN_S)
    onPhone({ trackId: 'track-c', baseMs: 0 })
    await vi.advanceTimersByTimeAsync(TEN_S)

    expect(playbackSession.getSnapshot().external?.spotifyTrackId).toBe('track-c')
    expect(reads()).toBe(2)
  })

  it('re-anchors on a seek, and not on drift inside the tolerance', async () => {
    await watching()
    const anchored = playbackSession.getSnapshot().anchor

    onPhone({ baseMs: 20_000 + EXTERNAL_SEEK_TOLERANCE_MS - 1 })
    await vi.advanceTimersByTimeAsync(TEN_S)
    expect(playbackSession.getSnapshot().anchor).toBe(anchored)

    onPhone({ baseMs: 300_000 })
    await vi.advanceTimersByTimeAsync(TEN_S)
    expect(playbackSession.getSnapshot().anchor?.ms).toBe(310_000)
  })

  it('sees a pause, then the resume', async () => {
    await watching()
    // Paused exactly where the clock already is: only the play state differs.
    await vi.advanceTimersByTimeAsync(TEN_S - 1)
    onPhone({ playing: false, baseMs: 20_000 + TEN_S - 1 })
    await vi.advanceTimersByTimeAsync(1)
    expect(playbackSession.getSnapshot().playing).toBe(false)
    const held = playbackSession.getSnapshot()

    // A held position is not drift: paused reads that agree change nothing.
    await vi.advanceTimersByTimeAsync(2 * TEN_S)
    expect(playbackSession.getSnapshot()).toBe(held)

    await vi.advanceTimersByTimeAsync(TEN_S - 1)
    onPhone({ playing: true })
    await vi.advanceTimersByTimeAsync(1)

    expect(playbackSession.getSnapshot().playing).toBe(true)
  })

  it('stops asking about a song left paused', async () => {
    await watching()
    onPhone({ playing: false, baseMs: 25_000 })
    await vi.advanceTimersByTimeAsync(TEN_S + EXTERNAL_PAUSED_WATCH_MS)
    const spent = reads()
    expect(spent).toBeGreaterThan(1)
    expect(spent).toBeLessThanOrEqual(1 + EXTERNAL_PAUSED_WATCH_MS / TEN_S)

    await vi.advanceTimersByTimeAsync(10 * TEN_S)

    expect(reads()).toBe(spent)
  })

  it('does not read while the page is hidden, and picks up again when it returns', async () => {
    await watching()
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    try {
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(3 * TEN_S)
      expect(reads()).toBe(0)

      visibility.mockReturnValue('visible')
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(TEN_S)
      expect(reads()).toBe(1)
    }
    finally {
      visibility.mockRestore()
    }
  })

  it('does not read in a mirror tab', async () => {
    await watching()
    setOwnership({ ownerTabId: 'other-tab', ownerPresent: true })

    await vi.advanceTimersByTimeAsync(3 * TEN_S)

    expect(reads()).toBe(0)
  })

  it('does not read when the audio is this tab\'s own SDK device, which pushes', async () => {
    mocks.inPageDeviceId = 'this-tab'
    phone.deviceId = 'this-tab'
    await watching()

    await vi.advanceTimersByTimeAsync(3 * TEN_S)

    expect(reads()).toBe(0)
  })

  it('an agreeing read still says where the sound is, and lifts "no device"', async () => {
    await watching()
    mocks.sendPlayerCommand.mockResolvedValue({ ok: false, reason: 'no-active-device' })
    await playbackSession.togglePlay()
    expect(playbackSession.getSnapshot().noActiveDevice).toBe(true)
    mocks.noteActiveDevice.mockClear()

    await vi.advanceTimersByTimeAsync(TEN_S)

    expect(mocks.noteActiveDevice).toHaveBeenLastCalledWith('phone')
    expect(playbackSession.getSnapshot().noActiveDevice).toBe(false)
  })

  it('stops when the surface closes', async () => {
    ownerless()
    await playbackSession.syncFromLive()
    watch()
    mocks.readLivePlayback.mockClear()
    await vi.advanceTimersByTimeAsync(TEN_S)
    const armed = vi.getTimerCount()
    release?.()
    release = null
    expect(vi.getTimerCount()).toBe(armed - 1)

    await vi.advanceTimersByTimeAsync(3 * TEN_S)

    expect(reads()).toBe(1)
  })

  it('stops on a failure asking again cannot fix, until another read gets an answer', async () => {
    await watching()
    answer = () => ({ state: 'unavailable' })
    await vi.advanceTimersByTimeAsync(5 * TEN_S)
    expect(reads()).toBe(1)
    expect(playbackSession.getSnapshot().external?.spotifyTrackId).toBe('track-a')

    answer = null
    await playbackSession.syncFromLive()
    mocks.readLivePlayback.mockClear()
    await vi.advanceTimersByTimeAsync(TEN_S)

    expect(reads()).toBe(1)
  })

  it('gives a retryable failure a bounded number of tries', async () => {
    await watching()
    answer = () => ({ state: 'unavailable', retryable: true })

    await vi.advanceTimersByTimeAsync(10 * TEN_S)

    expect(reads()).toBe(EXTERNAL_WATCH_FAILURE_BUDGET)
  })

  it('a failure that recovers does not count against the next one', async () => {
    await watching()
    answer = () => ({ state: 'unavailable', retryable: true })
    await vi.advanceTimersByTimeAsync((EXTERNAL_WATCH_FAILURE_BUDGET - 1) * TEN_S)
    answer = null
    await vi.advanceTimersByTimeAsync(TEN_S)
    answer = () => ({ state: 'unavailable', retryable: true })
    mocks.readLivePlayback.mockClear()

    await vi.advanceTimersByTimeAsync(10 * TEN_S)

    expect(reads()).toBe(EXTERNAL_WATCH_FAILURE_BUDGET)
  })

  it('does not take one idle read for a stop: the next song still arrives', async () => {
    await watching()
    let n = 0
    answer = () => {
      n += 1
      if (n === 1)
        return { state: 'idle' }
      onPhone({ trackId: 'track-b', baseMs: 0 })
      answer = null
      return phoneRead()
    }

    await vi.advanceTimersByTimeAsync(TEN_S + 2_000)

    expect(playbackSession.getSnapshot().external?.spotifyTrackId).toBe('track-b')
    expect(playbackSession.getSnapshot().playing).toBe(true)
    // …and the watch survived the idle in between.
    mocks.readLivePlayback.mockClear()
    await vi.advanceTimersByTimeAsync(TEN_S)
    expect(reads()).toBe(1)
  })

  it('accepts a stop that outlasts the boundary burst, and then stops reading', async () => {
    await watching()
    answer = () => ({ state: 'idle' })

    await vi.advanceTimersByTimeAsync(TEN_S + 5_000)
    expect(playbackSession.getSnapshot().external).toBeNull()
    const spent = reads()
    expect(spent).toBe(5)

    await vi.advanceTimersByTimeAsync(5 * TEN_S)
    expect(reads()).toBe(spent)
  })

  describe('the mini window (whileIdle)', () => {
    function watchIdle(): void {
      release = playbackSession.watchExternalPlayback({ whileIdle: true })
    }

    it('sees music started elsewhere while nothing was known', async () => {
      ownerless()
      answer = () => ({ state: 'idle' })
      watchIdle()
      await vi.advanceTimersByTimeAsync(3 * EXTERNAL_IDLE_INTERVAL_MS)
      expect(reads()).toBe(3)
      expect(playbackSession.getSnapshot().external).toBeNull()

      answer = null
      await vi.advanceTimersByTimeAsync(EXTERNAL_IDLE_INTERVAL_MS)

      expect(playbackSession.getSnapshot().external?.spotifyTrackId).toBe('track-a')
    })

    it('keeps watching a pause past the limit, without moving the held position', async () => {
      onPhone({ playing: false })
      ownerless()
      await playbackSession.syncFromLive()
      watchIdle()
      const held = playbackSession.getSnapshot()

      await vi.advanceTimersByTimeAsync(EXTERNAL_PAUSED_WATCH_MS + 60_000)
      expect(playbackSession.getSnapshot()).toBe(held)

      onPhone({ playing: true })
      await vi.advanceTimersByTimeAsync(EXTERNAL_IDLE_INTERVAL_MS)
      expect(playbackSession.getSnapshot().playing).toBe(true)
    })

    it('asks the owner tab while idle when this tab is only a mirror', async () => {
      setOwnership({ isOwner: false, ownerTabId: 'other', ownerPresent: true })
      watchIdle()
      mocks.ownershipPost.mockClear()
      await vi.advanceTimersByTimeAsync(2 * EXTERNAL_IDLE_INTERVAL_MS)

      expect(mocks.ownershipPost.mock.calls.filter(([m]) => m.type === 'sync-request')).toHaveLength(2)
      expect(reads()).toBe(0)
    })

    it('asks once a minute, not every five seconds, after Spotify refuses', async () => {
      ownerless()
      answer = () => ({ state: 'unavailable' })
      watchIdle()
      await vi.advanceTimersByTimeAsync(EXTERNAL_IDLE_INTERVAL_MS)
      expect(reads()).toBe(1)

      await vi.advanceTimersByTimeAsync(EXTERNAL_BLOCKED_RETRY_MS - 1)
      expect(reads()).toBe(1)
      answer = null
      await vi.advanceTimersByTimeAsync(1)

      expect(reads()).toBe(2)
      expect(playbackSession.getSnapshot().external?.spotifyTrackId).toBe('track-a')
    })
  })

  describe('a signal from the desktop app', () => {
    const LAST = PLAYBACK_SIGNAL_READS_MS.at(-1)!
    function signal(): void {
      window.dispatchEvent(new Event(PLAYBACK_SIGNAL_EVENT))
    }

    it('reads at once and shows the new song', async () => {
      await watching()
      onPhone({ trackId: 'track-b', baseMs: 0 })
      signal()
      await vi.advanceTimersByTimeAsync(0)

      expect(reads()).toBe(1)
      expect(playbackSession.getSnapshot().external?.spotifyTrackId).toBe('track-b')
      await vi.advanceTimersByTimeAsync(LAST)
      expect(reads()).toBe(1)
    })

    it('asks again while Spotify still answers with the old song', async () => {
      await watching()
      signal()
      await vi.advanceTimersByTimeAsync(300)
      expect(playbackSession.getSnapshot().external?.spotifyTrackId).toBe('track-a')

      onPhone({ trackId: 'track-b', baseMs: 0 })
      await vi.advanceTimersByTimeAsync(300)

      expect(reads()).toBe(2)
      expect(playbackSession.getSnapshot().external?.spotifyTrackId).toBe('track-b')
    })

    it('is bounded, and an agreeing answer changes nothing', async () => {
      await watching()
      const before = playbackSession.getSnapshot()
      signal()
      await vi.advanceTimersByTimeAsync(TEN_S - 1)

      expect(reads()).toBe(PLAYBACK_SIGNAL_READS_MS.length)
      expect(playbackSession.getSnapshot()).toBe(before)
    })

    it('lets a newer signal take over the reads of the one before', async () => {
      await watching()
      signal()
      await vi.advanceTimersByTimeAsync(100)
      signal()
      await vi.advanceTimersByTimeAsync(LAST)

      expect(reads()).toBe(PLAYBACK_SIGNAL_READS_MS.length)
    })

    it('costs one read when Spotify refuses', async () => {
      await watching()
      answer = () => ({ state: 'unavailable' })
      signal()
      await vi.advanceTimersByTimeAsync(LAST)

      expect(reads()).toBe(1)
    })

    it('collapses a run of skips', async () => {
      await watching()
      for (let i = 0; i < 8; i++) {
        onPhone({ trackId: `track-${i}`, baseMs: 0 })
        signal()
        await vi.advanceTimersByTimeAsync(100)
      }
      await vi.advanceTimersByTimeAsync(LAST)

      expect(playbackSession.getSnapshot().external?.spotifyTrackId).toBe('track-7')
      expect(reads()).toBeLessThanOrEqual(3)
    })

    it('never flips the member\'s own press back with a read that is still behind it', async () => {
      await watching()
      await finishPlayback(playbackSession.togglePlay())
      expect(playbackSession.getSnapshot().playing).toBe(false)
      mocks.readLivePlayback.mockClear()

      // Spotify still says "playing" for a moment after acknowledging the pause.
      signal()
      await vi.advanceTimersByTimeAsync(LOCAL_WRITE_SETTLE_MS - 1)
      expect(playbackSession.getSnapshot().playing).toBe(false)

      onPhone({ playing: false })
      await vi.advanceTimersByTimeAsync(LAST)
      expect(playbackSession.getSnapshot().playing).toBe(false)
      expect(reads()).toBe(1)
    })

    it('skipping outside playback with our own button does not wait out the settle time', async () => {
      await watching()
      await finishPlayback(playbackSession.next())
      mocks.readLivePlayback.mockClear()
      onPhone({ trackId: 'track-b', baseMs: 0 })
      signal()
      await vi.advanceTimersByTimeAsync(PLAYBACK_SIGNAL_READS_MS[1])

      expect(playbackSession.getSnapshot().external?.spotifyTrackId).toBe('track-b')
    })

    it('returns the watch to its normal pace after an outage', async () => {
      ownerless()
      answer = () => ({ state: 'unavailable' })
      release = playbackSession.watchExternalPlayback({ whileIdle: true })
      await vi.advanceTimersByTimeAsync(EXTERNAL_IDLE_INTERVAL_MS)
      answer = () => ({ state: 'idle' })
      signal()
      await vi.advanceTimersByTimeAsync(LAST)

      answer = null
      await vi.advanceTimersByTimeAsync(EXTERNAL_IDLE_INTERVAL_MS)
      expect(playbackSession.getSnapshot().external?.spotifyTrackId).toBe('track-a')
    })

    it.each([1_000, 1_700, 5_000])('still removes a finished queue row when the next song starts %i ms early', async (early) => {
      mocks.cachedUri.mockImplementation((trackId: string) => `spotify:track:${trackId}`)
      mocks.resolveUri.mockImplementation(async (trackId: string) => `spotify:track:${trackId}`)
      setQueue([row('a'), row('b')])
      onPhone({ trackId: 'track-a', baseMs: 0, durationMs: 180_000 })
      await startAt('a')
      watch()
      // `row()` lasts 180 s.
      await vi.advanceTimersByTimeAsync(phone.sinceMs + 180_000 - early - performance.now())
      onPhone({ trackId: 'track-b', baseMs: 0 })
      signal()
      await vi.advanceTimersByTimeAsync(early + 5_000)

      expect(mocks.deleteBucketItem.mock.calls.map(call => call[1])).toEqual(['a'])
    })

    it('is ignored once no surface watches', async () => {
      await watching()
      release?.()
      release = null
      signal()
      await vi.advanceTimersByTimeAsync(LAST)

      expect(reads()).toBe(0)
    })
  })

  it('stands aside while a command is settling', async () => {
    setQueue([row('a'), row('b')])
    await startAt('a')
    watch()
    mocks.readLivePlayback.mockClear()
    mocks.sendPlayerCommand.mockImplementation(() => new Promise(() => {}))
    void playbackSession.togglePlay()
    await flushPlaybackStart()

    await vi.advanceTimersByTimeAsync(2 * TEN_S)

    expect(reads()).toBe(0)
  })

  it('drops its read when a local command landed while it was in flight', async () => {
    setQueue([row('a'), row('b')])
    await startAt('a')
    watch()
    let land: (v: Record<string, unknown>) => void = () => {}
    mocks.readLivePlayback.mockImplementation(() => new Promise((resolve) => {
      land = resolve
    }))
    await vi.advanceTimersByTimeAsync(TEN_S)
    // The read is out. The member starts row b from this site meanwhile.
    const pending = playbackSession.playAt('b')
    await flushPlaybackStart()
    await finishPlayback(pending)
    expect(playbackSession.getSnapshot().currentItemId).toBe('b')

    land({ ...liveTrack('track-zzz'), readAtMs: performance.now(), deviceId: 'phone' })
    await flushPlaybackStart()

    expect(playbackSession.getSnapshot().currentItemId).toBe('b')
    expect(playbackSession.getSnapshot().external).toBeNull()
  })

  it('counts the interval from the last answer, whoever asked', async () => {
    await watching()
    await vi.advanceTimersByTimeAsync(6_000)
    await playbackSession.syncFromLive()
    mocks.readLivePlayback.mockClear()

    await vi.advanceTimersByTimeAsync(TEN_S - 1)
    expect(reads()).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(reads()).toBe(1)
  })

  it('starts when this tab becomes the reader, with no read in between', async () => {
    await watching()
    setOwnership({ ownerTabId: 'other-tab', ownerPresent: true })
    await vi.advanceTimersByTimeAsync(2 * TEN_S)
    expect(reads()).toBe(0)

    setOwnership({ ownerTabId: null, ownerPresent: false })
    await vi.advanceTimersByTimeAsync(TEN_S)

    expect(reads()).toBe(1)
  })

  it('comes back after standing aside for a read that then failed', async () => {
    await watching()
    let land: (v: Record<string, unknown>) => void = () => {}
    mocks.readLivePlayback.mockImplementationOnce(() => new Promise((resolve) => {
      land = resolve
    }))
    await vi.advanceTimersByTimeAsync(TEN_S - 1)
    // A lifecycle read is in flight when the interval comes round.
    const sync = playbackSession.syncFromLive()
    await vi.advanceTimersByTimeAsync(1)
    expect(reads()).toBe(1)
    // It fails: no answer, so nothing else restarts the watch.
    land({ state: 'unavailable' })
    await sync

    await vi.advanceTimersByTimeAsync(TEN_S)

    expect(reads()).toBe(2)
  })

  it('keeps watching the phone after the tab that owned playback closed', async () => {
    // The owner had played in its own tab, then the sound moved to the phone: its rung
    // still says in-page. Without the device beside it, the tab left behind believed
    // the closed tab's player would report changes, and never asked.
    onPhone({})
    await playbackSession.syncFromLive()
    const sent = mocks.ownershipPost.mock.calls.map(([m]) => m as OwnershipMessage).filter(m => m.type === 'state').at(-1) as Extract<OwnershipMessage, { type: 'state' }>
    expect(sent.state).toMatchObject({ activeDeviceId: 'phone' })

    playbackSession.__reset()
    setOwnership({ isOwner: false, ownerTabId: 'other-tab', ownerPresent: true })
    receiveOwnership({ type: 'state', from: 'other-tab', state: { ...(sent.state as object), rung: 'in-page' } })
    watch()
    expect(playbackSession.getSnapshot().activeDeviceId).toBe('phone')

    setOwnership({ ownerTabId: null, ownerPresent: false })
    mocks.readLivePlayback.mockClear()
    onPhone({ trackId: 'track-b', baseMs: 0 })
    await vi.advanceTimersByTimeAsync(TEN_S)
    expect(reads()).toBe(1)
    expect(playbackSession.getSnapshot().external?.spotifyTrackId).toBe('track-b')
  })

  it('does not carry a stop across an account change', async () => {
    await watching()
    answer = () => ({ state: 'unavailable' })
    await vi.advanceTimersByTimeAsync(TEN_S)
    answer = null
    playbackSession.__reset()
    setOwnership({ isOwner: true, ownerTabId: 'test-tab', ownerPresent: true })
    setQueue([row('a'), row('b')])
    await startAt('a')
    mocks.readLivePlayback.mockClear()

    await vi.advanceTimersByTimeAsync(TEN_S)

    expect(reads()).toBe(1)
  })
})
