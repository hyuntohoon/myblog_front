// The lyrics-only screen (owner, 2026-12-31): what it no longer shows, what it does
// on its own instead, and how a sentence split over lines is drawn.
import type { LyricsResponse } from './lyrics.api'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LyricsViewer } from './LyricsViewer'

const mocks = vi.hoisted(() => ({
  snapshot: { v: null as unknown as Record<string, unknown> },
  getLyrics: vi.fn(),
  requestTranslation: vi.fn(),
  seekTo: vi.fn(async () => ({ ok: true })),
  next: vi.fn(),
  isOwner: { v: true },
}))

const provider = { provider: 'spotify', trackId: null, videoId: null, title: null }

vi.mock('@lib/playback/session', () => ({
  EPOCH_RESTART_MS: 5_000,
  nonCoalescingBlocked: () => false,
  playbackSession: {
    subscribe: () => () => {},
    getSnapshot: () => mocks.snapshot.v,
    getServerSnapshot: () => mocks.snapshot.v,
    currentSpotifyTrackId: () => 'A',
    currentRow: () => null,
    observeLive: vi.fn(async () => ({ k: 'mirror' })),
    watchExternalPlayback: () => () => {},
    boundaryConfirmationPending: () => false,
    syncFromLive: vi.fn(),
    seekTo: mocks.seekTo,
    next: mocks.next,
  },
}))
vi.mock('@lib/playback/provider', () => ({
  providerStore: { subscribe: () => () => {}, getSnapshot: () => provider, getServerSnapshot: () => provider },
}))
vi.mock('@lib/playback/uris', () => ({ cachedUri: vi.fn(), resolveUri: vi.fn() }))
vi.mock('@lib/playback/ownership', () => ({ canControlPlayback: () => true }))
vi.mock('./lyrics.api', () => ({ getLyrics: mocks.getLyrics, requestTranslation: mocks.requestTranslation }))
vi.mock('./playback.api', () => ({ readLivePlayback: vi.fn(async () => ({ state: 'idle' })) }))
vi.mock('./queue.api', () => ({ readQueue: vi.fn() }))
vi.mock('@lib/useDismissable', () => ({ useDismissable: () => {} }))
vi.mock('@lib/useScrollLock', () => ({ useScrollLock: () => {} }))
vi.mock('../NowPlaying', () => ({ ArtistNames: ({ text }: { text: string | null }) => <span>{text}</span> }))
vi.mock('@lib/owner', () => ({ isOwnerUser: () => Promise.resolve(mocks.isOwner.v) }))

function doc(patch: Partial<LyricsResponse> = {}): LyricsResponse {
  return {
    availability: 'ok',
    normalizer_version: 1,
    trackable: true,
    source_kind: 'synced',
    translation: { status: 'none' },
    segments: [
      { i: 0, text: 'first line', start_ms: 1_000 },
      { i: 1, text: 'second line', start_ms: 60_000 },
      { i: 2, text: 'third line', start_ms: 90_000, cont: true },
      { i: 3, text: 'fourth line', start_ms: 120_000 },
    ],
    ...patch,
  } as LyricsResponse
}

async function flush() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
}

async function open() {
  const view = render(
    <LyricsViewer spotifyTrackId="A" canRefresh initialTrack="Title A" initialArtist="Artist A" onClose={() => {}} />,
  )
  await flush()
  return view
}

const panel = () => document.querySelector<HTMLElement>('.lyv-panel')!
const artistLine = () => document.querySelector('.lyv-artist')!.textContent
const line = (text: string) => screen.getByText(text).closest('button')!

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  localStorage.clear()
  mocks.isOwner.v = true
  mocks.snapshot.v = {
    currentItemId: null,
    external: null,
    playing: true,
    anchor: null,
    durationMs: null,
    notice: null,
    noActiveDevice: false,
    pendingItemId: null,
    pendingLabel: null,
    transportBusy: false,
  }
  mocks.getLyrics.mockResolvedValue(doc())
  mocks.requestTranslation.mockResolvedValue({ status: 'requested' })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('the screen has no controls of its own for lyrics', () => {
  it('offers no 번역, 전체 가사, 다른 가사, 신고, refresh or settings button', async () => {
    await open()
    const names = screen.getAllByRole('button').map(b => b.getAttribute('aria-label') ?? b.textContent)
    expect(names.filter(n => /번역|전체 가사|다른 가사|틀려요|새로고침|설정/.test(n ?? ''))).toEqual([])
  })
})

describe('translation is asked for without a press', () => {
  it('asks once, says so for a few seconds, then shows the artist again', async () => {
    await open()
    expect(mocks.requestTranslation).toHaveBeenCalledTimes(1)
    expect(mocks.requestTranslation).toHaveBeenCalledWith('A')
    expect(artistLine()).toBe('번역 준비 중')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_100)
    })
    expect(artistLine()).toBe('Artist A')
  })

  it('asks again for a stale one', async () => {
    mocks.getLyrics.mockResolvedValue(doc({ translation: { status: 'stale' } }))
    await open()
    expect(mocks.requestTranslation).toHaveBeenCalledTimes(1)
  })

  it('does not ask again for a failed one, and says it once', async () => {
    mocks.getLyrics.mockResolvedValue(doc({ translation: { status: 'failed' } }))
    await open()
    expect(mocks.requestTranslation).not.toHaveBeenCalled()
    expect(artistLine()).toBe('이번에는 번역하지 못했어요')
  })

  it('says when the request itself fails', async () => {
    mocks.requestTranslation.mockRejectedValue(new Error('HTTP 500'))
    await open()
    await flush()
    expect(artistLine()).toBe('이번에는 번역하지 못했어요')
  })

  it('does not ask for a member', async () => {
    mocks.isOwner.v = false
    await open()
    expect(mocks.requestTranslation).not.toHaveBeenCalled()
    expect(artistLine()).toBe('Artist A')
  })

  it('does not ask for a Korean song', async () => {
    mocks.getLyrics.mockResolvedValue(doc({ segments: [{ i: 0, text: '창문을 세다가', start_ms: 1_000 }] }))
    await open()
    expect(mocks.requestTranslation).not.toHaveBeenCalled()
  })

  it('neither asks nor shows one when the setting is off', async () => {
    localStorage.setItem('lyv:translation', 'off')
    mocks.getLyrics.mockResolvedValue(doc({ translation: { status: 'done' }, segments: [{ i: 0, text: 'first line', start_ms: 1_000, text_ko: '첫 줄' }] }))
    await open()
    expect(mocks.requestTranslation).not.toHaveBeenCalled()
    expect(screen.queryByText('첫 줄')).toBeNull()
  })

  it('control: the same song with the setting on shows it', async () => {
    mocks.getLyrics.mockResolvedValue(doc({ translation: { status: 'done' }, segments: [{ i: 0, text: 'first line', start_ms: 1_000, text_ko: '첫 줄' }] }))
    await open()
    expect(screen.getByText('첫 줄')).toBeTruthy()
  })
})

describe('a sentence split over lines', () => {
  it('lifts the other line of the sung sentence and joins them', async () => {
    await open()
    fireEvent.keyDown(panel(), { key: 'ArrowDown' })
    expect(line('second line').className).toContain('is-focus')
    expect(line('second line').className).toContain('join-next')
    expect(line('third line').className).toContain('is-mate')
    expect(line('first line').className).not.toContain('is-near')
    expect(document.querySelector('.lyv-list')!.hasAttribute('data-grouped')).toBe(true)
  })

  it('leaves a song without marks as it was', async () => {
    mocks.getLyrics.mockResolvedValue(doc({ segments: [{ i: 0, text: 'first line', start_ms: 1_000 }, { i: 1, text: 'second line', start_ms: 60_000 }] }))
    await open()
    expect(document.querySelector('.lyv-list')!.hasAttribute('data-grouped')).toBe(false)
    expect(line('second line').className).toContain('is-near')
  })
})

describe('background setting', () => {
  it('is 또렷하게 until 흐리게 is chosen', async () => {
    await open()
    expect(panel().dataset.lyvStyle).toBe('flat')
    cleanup()
    localStorage.setItem('lyv:style', 'blur')
    await open()
    expect(panel().dataset.lyvStyle).toBe('blur')
  })
})

describe('the buttons on a phone', () => {
  const hide = () => act(async () => {
    await vi.advanceTimersByTimeAsync(3_100)
  })

  it('leave after three seconds, and the tap that brings them back does not seek', async () => {
    await open()
    expect(panel().dataset.lyvControls).toBe('shown')
    await hide()
    expect(panel().dataset.lyvControls).toBe('hidden')

    fireEvent.pointerDown(line('second line'), { button: 0 })
    fireEvent.click(line('second line'))
    expect(panel().dataset.lyvControls).toBe('shown')
    expect(mocks.seekTo).not.toHaveBeenCalled()

    fireEvent.pointerDown(line('second line'), { button: 0 })
    fireEvent.click(line('second line'))
    expect(mocks.seekTo).toHaveBeenCalledTimes(1)
  })

  it('seek at once from the keyboard while hidden', async () => {
    await open()
    await hide()
    fireEvent.keyDown(line('second line'), { key: 'Enter' })
    fireEvent.click(line('second line'))
    expect(mocks.seekTo).toHaveBeenCalledTimes(1)
  })

  it('stay while the music is paused', async () => {
    mocks.snapshot.v = { ...mocks.snapshot.v, playing: false }
    await open()
    await hide()
    expect(panel().dataset.lyvControls).toBe('shown')
  })
})

describe('the revealing tap on a hidden button', () => {
  const next = () => screen.getByRole('button', { name: '다음 곡' })

  it('brings the buttons back without pressing one', async () => {
    await open()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_100)
    })

    fireEvent.pointerDown(next(), { button: 0 })
    fireEvent.click(next())
    expect(mocks.next).not.toHaveBeenCalled()

    fireEvent.pointerDown(next(), { button: 0 })
    fireEvent.click(next())
    expect(mocks.next).toHaveBeenCalledTimes(1)
  })
})

describe('a message said twice', () => {
  it('shows again when the same failure repeats', async () => {
    mocks.seekTo.mockResolvedValue({ ok: false })
    mocks.getLyrics.mockResolvedValue(doc({ translation: { status: 'done' } }))
    await open()
    const fail = async () => {
      fireEvent.keyDown(line('second line'), { key: 'Enter' })
      fireEvent.click(line('second line'))
      await flush()
    }

    await fail()
    expect(artistLine()).toBe('그 위치로 이동하지 못했어요')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_100)
    })
    expect(artistLine()).toBe('Artist A')

    await fail()
    expect(artistLine()).toBe('그 위치로 이동하지 못했어요')
  })
})

describe('the way back to the sung line', () => {
  const arrow = () => screen.getByRole('button', { name: '지금 줄로' }).querySelector('path')!.getAttribute('d')

  it('is an icon whose arrow points at it', async () => {
    mocks.snapshot.v = { ...mocks.snapshot.v, anchor: { ms: 61_000, wallMs: performance.now() } }
    await open()
    fireEvent.keyDown(panel(), { key: 'ArrowDown' })
    expect(screen.getByRole('button', { name: '지금 줄로' }).textContent).toBe('')
    const up = arrow()
    fireEvent.keyDown(panel(), { key: 'ArrowUp' })
    fireEvent.keyDown(panel(), { key: 'ArrowUp' })
    expect(arrow()).not.toBe(up)
  })
})

describe('the browser chrome around the screen', () => {
  it('takes the screen colour and gives it back', async () => {
    const meta = document.createElement('meta')
    meta.name = 'theme-color'
    meta.content = '#f5f3ee'
    document.head.append(meta)
    const view = await open()
    expect(meta.content).toBe('#1f4543')
    view.unmount()
    expect(meta.content).toBe('#f5f3ee')
    meta.remove()
  })
})
