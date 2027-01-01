// The window around a playing song: lists that keep the song at hand, the queue at
// the current row, one-press albums, notices that leave.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BoardAlbum, BoardBucket } from '@lib/buckets'
import { PLAYBACK_KIND } from '@lib/buckets'
import { playbackSession } from '@lib/playback/session'
import { TRANSLATION_KEY } from '../lyrics/LyricsLine'
import { bucketStore } from '@lib/pocketBuckit/bucketStore'
import MiniPlayer, { NOTICE_MS } from './MiniPlayer'

vi.mock('@lib/auth', async importOriginal => ({
  ...await importOriginal<typeof import('@lib/auth')>(),
  isLoggedIn: () => true,
}))

const song = (n: number) => ({ itemId: `q${n}`, itemType: 'playback', trackId: `t${n}`, title: `Song ${n}`, artist: `Artist ${n}`, albumId: null, cover: null, durationSec: 200 }) as unknown as BoardAlbum
const album = (n: number) => ({ itemId: `a${n}`, itemType: 'album', albumId: `al${n}`, title: `Album ${n}`, artist: 'Band', cover: null }) as unknown as BoardAlbum
const bucket = (id: string, kind: string, albums: BoardAlbum[]) => ({ id, name: id, kind, albums, children: [] }) as unknown as BoardBucket
const QUEUE = bucket('queue', PLAYBACK_KIND, [1, 2, 3, 4].map(song))

const idle = playbackSession.getSnapshot()
const playing = { ...idle, currentItemId: 'q2', playing: true, durationMs: 200_000, volumePercent: 40, capabilityTier: 'full' as const }
let state = playing
const listeners = new Set<() => void>()
function change(next: Partial<typeof state>) {
  return act(() => {
  state = { ...state, ...next }
  listeners.forEach(l => l())
})
}
const scrolled = vi.fn()

beforeEach(() => {
  localStorage.clear()
  state = playing
  Object.assign(window, { innerHeight: 640 })
  vi.spyOn(playbackSession, 'getSnapshot').mockImplementation(() => state)
  vi.spyOn(playbackSession, 'subscribe').mockImplementation((l) => {
    listeners.add(l)
    return () => listeners.delete(l)
  })
  vi.spyOn(playbackSession, 'watchExternalPlayback').mockReturnValue(() => {})
  vi.spyOn(playbackSession, 'currentSpotifyTrackId').mockReturnValue(null)
  vi.spyOn(playbackSession, 'prefetch').mockImplementation(() => undefined as never)
  vi.spyOn(playbackSession, 'togglePlay').mockResolvedValue(undefined as never)
  vi.spyOn(playbackSession, 'seekTo').mockResolvedValue(null)
  vi.spyOn(bucketStore, 'ensureFresh').mockResolvedValue(undefined as never)
  Element.prototype.scrollIntoView = scrolled
  bucketStore.setTree([QUEUE, bucket('first', 'review', [album(1)]), bucket('second', 'review', [album(2)])])
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  scrolled.mockClear()
  listeners.clear()
})

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))

describe('the window while a song plays', () => {
  it('always shows its controls on the cover screen, and names the next song', () => {
    render(<MiniPlayer />)
    expect(screen.getByRole('button', { name: '일시정지' })).toBeTruthy()
    expect(screen.getByRole('slider', { name: '재생 위치' })).toBeTruthy()
    expect(screen.getByRole('button', { name: /다음 ?Song 3/ })).toBeTruthy()
  })

  it('names no next song while Spotify shuffles', () => {
    state = { ...playing, shuffle: true }
    render(<MiniPlayer />)
    expect(screen.queryByText(/Song 3/)).toBeNull()
    expect(screen.getByRole('button', { name: '대기열' })).toBeTruthy()
  })

  it('keeps the song and its pause under both lists', () => {
    render(<MiniPlayer />)
    click('버킷')
    const now = within(screen.getByRole('group', { name: '지금 곡' }))
    expect(now.getByText('Song 2')).toBeTruthy()
    fireEvent.click(now.getByRole('button', { name: '일시정지' }))
    expect(playbackSession.togglePlay).toHaveBeenCalledTimes(1)
    click('뒤로')
    fireEvent.keyDown(document.body, { code: 'KeyQ' })
    expect(screen.getByRole('region', { name: '대기열' })).toBeTruthy()
    expect(screen.getByRole('group', { name: '지금 곡' })).toBeTruthy()
  })

  it('opens the queue at the current song, with artists', () => {
    render(<MiniPlayer />)
    click(/다음 ?Song 3/)
    expect(scrolled.mock.instances).toHaveLength(1)
    expect((scrolled.mock.instances[0] as HTMLElement).dataset.itemId).toBe('q2')
    expect((scrolled.mock.instances[0] as HTMLElement).dataset.next).toBe('다음 2곡')
    expect(within(screen.getByRole('region', { name: '대기열' })).getByText('Artist 4')).toBeTruthy()
  })

  it('plays an album from its row, and opens it from its name', async () => {
    const replace = vi.spyOn(playbackSession, 'replaceQueueAndPlay').mockResolvedValue({ ok: true } as never)
    render(<MiniPlayer />)
    click('버킷')
    click('Album 1 재생')
    await waitFor(() => expect(replace).toHaveBeenCalledWith({ kind: 'album', albumId: 'al1', title: 'Album 1' }))
    // Playing goes back to the player.
    await waitFor(() => expect(screen.queryByRole('region', { name: '내 버킷' })).toBeNull())
    click('버킷')
    fireEvent.click(screen.getByTitle('Album 1'))
    expect(screen.getByRole('region', { name: '수록곡' })).toBeTruthy()
    expect(replace).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(document.body, { code: 'Escape' })
    expect(screen.getByRole('region', { name: '내 버킷' })).toBeTruthy()
  })

  it('comes back to the bucket chosen last', () => {
    const view = render(<MiniPlayer />)
    click('버킷')
    fireEvent.change(screen.getByLabelText('버킷'), { target: { value: 'second' } })
    view.unmount()
    render(<MiniPlayer />)
    click('버킷')
    expect(screen.getByTitle('Album 2')).toBeTruthy()
  })

  it('counts repeated seeks on from the last one', () => {
    render(<MiniPlayer />)
    fireEvent.keyDown(document.body, { code: 'ArrowRight' })
    fireEvent.keyDown(document.body, { code: 'ArrowRight' })
    expect(vi.mocked(playbackSession.seekTo).mock.calls.map(c => c[0])).toEqual([5_000, 10_000])
  })

  it('starts a new run of seeks with the next song', () => {
    const track = vi.mocked(playbackSession.currentSpotifyTrackId)
    track.mockReturnValue('one')
    render(<MiniPlayer />)
    fireEvent.keyDown(document.body, { code: 'ArrowRight' })
    track.mockReturnValue('two')
    change({ currentItemId: 'q3' })
    fireEvent.keyDown(document.body, { code: 'ArrowRight' })
    expect(vi.mocked(playbackSession.seekTo).mock.calls.map(c => c[0])).toEqual([5_000, 5_000])
  })

  it('turns translations off and on with the web setting', () => {
    render(<MiniPlayer />)
    const press = (checked: string) => {
      click('더 보기')
      const item = screen.getByRole('menuitemcheckbox', { name: '번역 함께 보기' })
      expect(item.getAttribute('aria-checked')).toBe(checked)
      fireEvent.click(item)
    }
    press('true')
    expect(localStorage.getItem(TRANSLATION_KEY)).toBe('off')
    press('false')
    expect(localStorage.getItem(TRANSLATION_KEY)).toBe('on')
  })

  it('can be dragged by the blurred sides of a wide cover', () => {
    state = { ...playing, external: { spotifyTrackId: null, title: 'Song', artist: 'Band', albumCoverUrl: 'data:,' } } as unknown as typeof playing
    const { container } = render(<MiniPlayer />)
    expect(container.querySelector('.mini-art .lyv-bg')!.hasAttribute('data-tauri-drag-region')).toBe(true)
  })

  it('keeps the lyric font choice behind ⋯', () => {
    render(<MiniPlayer />)
    click('더 보기')
    fireEvent.click(screen.getByRole('menuitem', { name: '가사 글꼴' }))
    expect(screen.getByRole('dialog', { name: '가사 글꼴' })).toBeTruthy()
  })

  it('draws a low window with its own controls and a progress line', () => {
    Object.assign(window, { innerHeight: 130 })
    const { container } = render(<MiniPlayer />)
    expect(container.querySelector('.mini')!.getAttribute('data-look')).toBe('row')
    expect(container.querySelector('.mini-hair')).toBeTruthy()
    expect(screen.getByRole('button', { name: '일시정지' })).toBeTruthy()
  })
})

describe('notices', () => {
  it('lets a failure leave, and says it again when it happens again', () => {
    vi.useFakeTimers()
    render(<MiniPlayer />)
    const fail = () => change({ notice: { tone: 'error', message: '실패했어요', reason: 'transient' } })
    fail()
    expect(screen.getByRole('alert').textContent).toBe('실패했어요')
    act(() => void vi.advanceTimersByTime(NOTICE_MS))
    expect(screen.queryByRole('alert')).toBeNull()
    fail()
    expect(screen.getByRole('alert')).toBeTruthy()
  })

  it('keeps the missing-device line, which explains the disabled buttons', () => {
    vi.useFakeTimers()
    render(<MiniPlayer />)
    change({ noActiveDevice: true, notice: { tone: 'error', message: '기기가 없어요', reason: 'no-active-device' } })
    act(() => void vi.advanceTimersByTime(NOTICE_MS * 3))
    expect(screen.getByRole('alert').textContent).toBe('기기가 없어요')
  })
})
