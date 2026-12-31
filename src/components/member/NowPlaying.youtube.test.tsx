// FEAT-playback-player-redesign Step 1.3 — the card's buttons while YouTube is the
// provider. The session and the provider are REAL; only the two adapters are stubs,
// and each stub keeps track of whether it is making sound, so the assertion is the
// thing a listener would notice: never two players at once.
import type { LivePlayback } from './lyrics/playback.api'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetProviderState, getActiveProvider } from '@lib/playback/provider'
import { playbackSession } from '@lib/playback/session'
import { NowPlaying } from './NowPlaying'

const mocks = vi.hoisted(() => ({
  changed: 'myblog:playback-changed',
  sounding: { spotify: false, youtube: false },
  spotifyPlay: vi.fn(),
  spotifyCommand: vi.fn(),
  youtubeCommand: vi.fn(),
  live: vi.fn(),
  cached: vi.fn(),
  recent: vi.fn(),
  ownership: { tabId: 'card', ownerTabId: 'card', isOwner: true, ownerPresent: true },
}))

vi.mock('@lib/spotifyPlayback', () => ({
  IN_PAGE_MESSAGE: '이 브라우저에서 재생 중 (음질 제한)',
  MYBLOG_PLAYBACK_CHANGED: 'myblog:playback-changed',
  getActiveRung: () => null,
  getInPageDeviceId: () => null,
  noteActiveDevice: vi.fn(),
  play: mocks.spotifyPlay,
  sendPlayerCommand: mocks.spotifyCommand,
  getStreamingToken: vi.fn(async () => ({ ok: true, token: 'test', expiresAt: Date.now() + 60_000 })),
  getTrackLiked: vi.fn(async () => ({ ok: true, liked: false })),
  setTrackLiked: vi.fn(async () => ({ ok: true })),
  listDevices: vi.fn(async () => ({ ok: true, devices: [] })),
  transferPlayback: vi.fn(async () => ({ ok: true })),
  sendPlaybackMode: vi.fn(async () => ({ ok: true })),
}))
vi.mock('@lib/youtubePlayback', () => ({
  loadIframeApi: () => new Promise(resolve => setTimeout(resolve, 20)),
  play: vi.fn(async () => {
    mocks.sounding.youtube = true
    window.dispatchEvent(new CustomEvent(mocks.changed))
    return { ok: true, rung: 'in-page', degraded: false, message: 'YouTube 재생' }
  }),
  sendPlayerCommand: mocks.youtubeCommand,
  getNowPlaying: () => ({ videoId: 'abcdefghijk', playing: mocks.sounding.youtube, positionMs: 1_000, durationMs: 180_000 }),
  getYouTubeHost: () => document.body,
  setYouTubeHost: (host: unknown) => {
    if (host === null)
      mocks.sounding.youtube = false
  },
  videoIdFromUri: (uri: string) => uri.slice('youtube:video:'.length),
  sendPlaybackMode: vi.fn(async () => ({ ok: false, reason: 'no-capability' })),
  getTrackLiked: vi.fn(async () => ({ ok: false, reason: 'no-capability' })),
  setTrackLiked: vi.fn(async () => ({ ok: false, reason: 'no-capability' })),
  listDevices: vi.fn(async () => ({ ok: true, devices: [] })),
  transferPlayback: vi.fn(async () => ({ ok: false, reason: 'no-capability' })),
}))
vi.mock('@lib/playback/uris', () => ({
  resolveUriDetailed: vi.fn(async () => ({ kind: 'uri', uri: 'youtube:video:abcdefghijk' })),
  resolveTail: vi.fn(async () => ({ resolved: [], failed: [] })),
  prefetchUris: vi.fn(async () => undefined),
  cachedUri: mocks.cached,
  rememberSpotifyUri: vi.fn(),
}))
vi.mock('@lib/playback/ownership', () => ({
  playbackOwnership: {
    getSnapshot: () => mocks.ownership,
    getServerSnapshot: () => mocks.ownership,
    ensureOwner: vi.fn(async () => true),
    subscribe: () => () => {},
    onMessage: () => () => {},
    post: vi.fn(),
  },
}))
vi.mock('./lyrics/playback.api', () => ({ readLivePlayback: mocks.live }))
vi.mock('./spotify.api', () => ({
  getNowPlayingData: vi.fn(async () => null),
  listRecentlyListened: vi.fn(async () => ({ items: [] })),
  listRecentTracks: mocks.recent,
}))
vi.mock('./integrations.api', () => ({
  getIntegrations: vi.fn(async () => null),
  spotifyScopeGeneration: vi.fn(),
}))
vi.mock('@lib/auth', async original => ({
  ...await original<typeof import('@lib/auth')>(),
  isLoggedIn: () => true,
}))

function spotifyLive(state: 'playing' | 'paused'): LivePlayback {
  return {
    state,
    trackId: 'phone-track',
    progressMs: 5_000,
    readAtMs: performance.now(),
    durationMs: 200_000,
    track: 'Phone Track',
    artist: 'artist',
    artists: [],
    album: 'album',
    albumSpotifyId: null,
    albumCoverUrl: null,
    deviceName: 'Phone',
    shuffle: false,
    repeat: 'off',
    volumePercent: 50,
    contextUri: null,
    contextType: null,
  } as unknown as LivePlayback
}

async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_000)
  })
}

async function mountCard() {
  render(createElement(NowPlaying, { variant: 'full' }))
  await settle()
}

async function startVideo() {
  await act(async () => {
    const pending = playbackSession.replaceQueueAndPlay({ kind: 'track', trackId: 'mapped-track', title: 'Video Song' })
    await vi.advanceTimersByTimeAsync(1_000)
    expect((await pending).ok).toBe(true)
  })
  await settle()
  expect(getActiveProvider()).toBe('youtube')
  expect(mocks.sounding).toEqual({ spotify: false, youtube: true })
}

async function press(name: string | RegExp) {
  fireEvent.click(screen.getByRole('button', { name }))
  await settle()
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as unknown as typeof window.matchMedia
  playbackSession.__reset()
  __resetProviderState()
  Object.assign(mocks.sounding, { spotify: false, youtube: false })
  mocks.recent.mockResolvedValue({ items: [{ spotify_track_id: 'last-track', track_name: 'Last Track', artist_name: 'artist' }] })
  mocks.cached.mockReturnValue(undefined)
  mocks.live.mockResolvedValue({ state: 'idle' })
  mocks.spotifyPlay.mockImplementation(async () => {
    mocks.sounding.spotify = true
    return { ok: true, rung: 'remote', degraded: false, message: 'Spotify 재생' }
  })
  // The real adapter announces every transport command it lands.
  mocks.spotifyCommand.mockImplementation(async (cmd: { kind: string }) => {
    if (cmd.kind === 'play')
      mocks.sounding.spotify = true
    if (cmd.kind === 'pause')
      mocks.sounding.spotify = false
    window.dispatchEvent(new CustomEvent(mocks.changed))
    return { ok: true }
  })
  mocks.youtubeCommand.mockImplementation((cmd: { kind: string }) => {
    mocks.sounding.youtube = cmd.kind !== 'pause'
    return { ok: true }
  })
})

afterEach(async () => {
  cleanup()
  playbackSession.__reset()
  __resetProviderState()
  await vi.runOnlyPendingTimersAsync()
  vi.clearAllTimers()
  vi.useRealTimers()
})

describe('nowPlaying card while YouTube is playing', () => {
  it('pauses and resumes the video, never starting Spotify beside it', async () => {
    mocks.live.mockResolvedValue(spotifyLive('paused'))
    mocks.cached.mockReturnValue('spotify:track:mapped-track')
    await mountCard()
    await startVideo()

    await press('일시정지')
    expect(mocks.sounding).toEqual({ spotify: false, youtube: false })
    await press('재생')
    expect(mocks.sounding).toEqual({ spotify: false, youtube: true })
  })

  it('does not put the paused Spotify track back over the video', async () => {
    mocks.live.mockResolvedValue(spotifyLive('paused'))
    await mountCard()
    expect(screen.getByText('Phone Track')).toBeInTheDocument()
    await startVideo()

    await press('새로고침')
    expect(screen.queryByText('Phone Track')).not.toBeInTheDocument()
  })

  it('stops the video before 이어듣기 starts Spotify', async () => {
    await mountCard()
    await startVideo()

    await press('Last Track 이어듣기')
    expect(mocks.sounding).toEqual({ spotify: true, youtube: false })
  })
})
