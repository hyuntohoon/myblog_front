// ARCH-playback-authority-convergence Step 4 — G2.
//
// `곡 정보` sat on two playback surfaces (the desktop panel's entry row and the
// mobile sheet's entry strip) wired, at BOTH of its call sites, to
// `NOOP_PLAYBACK_ENTRY` — a handler whose body was `{}`. Pressing it did
// nothing, said nothing, and had done nothing for as long as it had existed.
//
// The fix is not "delete the feature": the product may yet grow a track-detail
// destination. It is that the entry renders only where it HAS one, so the
// affordance and the destination can never drift apart again.
import type { BoardAlbum, BoardBucket } from '@lib/buckets'
import type { PlaybackSessionState } from '@lib/playback/session'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PLAYBACK_KIND } from '@lib/buckets'
import { ENT_OPEN_ALBUM } from '@lib/entityEvents'
import { playbackSession } from '@lib/playback/session'
import { bucketStore } from '@lib/pocketBuckit/bucketStore'
import { PlaybackEntries, PlaybackNotices, PlaybackQueue } from './PlaybackPanel'

const mocks = vi.hoisted(() => ({ lookupCatalogAlbumId: vi.fn(), deleteBucketItem: vi.fn() }))
vi.mock('@lib/spotifyCatalog', () => ({ lookupCatalogAlbumId: mocks.lookupCatalogAlbumId }))
vi.mock('@lib/buckets', async importOriginal => ({
  ...await importOriginal<typeof import('@lib/buckets')>(),
  deleteBucketItem: mocks.deleteBucketItem,
}))

const STATE = { external: null } as unknown as PlaybackSessionState
const ROW = { itemId: 'i1', trackId: 't1', title: 'So What' } as unknown as BoardAlbum

describe('the playback entry row only offers what it can reach (G2)', () => {
  it('renders no 트랙 정보 when there is no destination to send it to', () => {
    render(<PlaybackEntries current={ROW} state={STATE} onOpenLyrics={() => {}} />)

    // The two entries that DO go somewhere are still there — this is the control
    // that the row rendered at all, so an absent 트랙 정보 means "not offered",
    // not "nothing rendered".
    expect(screen.getByText('가사')).toBeTruthy()
    expect(screen.getByText('앨범 정보')).toBeTruthy()
    expect(screen.queryByText('곡 정보')).toBeNull()
  })

  it('renders it, and wires it, the moment a destination is passed', () => {
    const onOpenTrackInfo = vi.fn()
    render(<PlaybackEntries current={ROW} state={STATE} onOpenLyrics={() => {}} onOpenTrackInfo={onOpenTrackInfo} />)

    fireEvent.click(screen.getByText('곡 정보'))

    expect(onOpenTrackInfo).toHaveBeenCalledWith(ROW, STATE)
  })
})

describe('a press that cannot do its job says so', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    act(() => playbackSession.dismissNotice())
  })

  const external = (spotifyAlbumId: string | null) =>
    ({ external: { title: 'X', artist: 'Y', spotifyAlbumId } }) as unknown as PlaybackSessionState
  const pressAlbum = (current: BoardAlbum | null, state: PlaybackSessionState) => {
    render(<PlaybackEntries current={current} state={state} onOpenLyrics={() => {}} />)
    fireEvent.click(screen.getByText('앨범 정보'))
  }
  const message = () => playbackSession.getSnapshot().notice?.message

  it('앨범 정보 opens an album the catalog has, with no message', async () => {
    const opened = vi.fn()
    window.addEventListener(ENT_OPEN_ALBUM, opened)
    mocks.lookupCatalogAlbumId.mockResolvedValue('db-1')
    pressAlbum(null, external('sp-1'))
    await waitFor(() => expect(opened).toHaveBeenCalledTimes(1))
    window.removeEventListener(ENT_OPEN_ALBUM, opened)
    expect(message()).toBeUndefined()
  })

  it('앨범 정보 says the album is not in the catalog', async () => {
    mocks.lookupCatalogAlbumId.mockResolvedValue(null)
    pressAlbum(null, external('sp-1'))
    await waitFor(() => expect(message()).toBe('아직 buckit에 없는 앨범이에요'))
  })

  it('앨범 정보 says a failed lookup failed', async () => {
    mocks.lookupCatalogAlbumId.mockRejectedValue(new Error('500'))
    pressAlbum(null, external('sp-1'))
    await waitFor(() => expect(message()).toBe('앨범 정보를 불러오지 못했어요. 다시 시도해 주세요'))
  })

  it.each([
    ['a row', ROW, STATE],
    ['a song from outside the queue', null, external(null)],
  ])('앨범 정보 says so for %s that names no album', (_, current, state) => {
    pressAlbum(current, state)
    expect(message()).toBe('이 곡은 앨범 정보를 볼 수 없어요')
  })

  it.each([
    ['says a refused removal failed, and keeps the row', () => Promise.reject(new Error('500')), '대기열에서 빼지 못했어요. 다시 시도해 주세요', 1],
    ['says nothing about one that worked', () => Promise.resolve(), undefined, 0],
  ])('× %s', async (_, answer, expected, left) => {
    bucketStore.setTree([{ id: 'queue', kind: PLAYBACK_KIND, albums: [ROW], children: [] } as unknown as BoardBucket])
    mocks.deleteBucketItem.mockImplementation(answer)
    const model = { state: playbackSession.getSnapshot(), queue: [ROW], current: null, pending: null, elapsedMs: 0, durationMs: null }
    render(<PlaybackQueue model={model} removable />)

    fireEvent.click(screen.getByRole('button', { name: 'So What 대기열에서 빼기' }))
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve))
    })

    expect(message()).toBe(expected)
    expect(bucketStore.getTree()[0].albums).toHaveLength(left)
  })
})

describe('다시 시도 is offered only for a song that failed to start', () => {
  const failed = (retryItemId?: string) =>
    ({ ...playbackSession.getSnapshot(), currentItemId: 'other', notice: { tone: 'error', message: '실패', retryItemId } }) as PlaybackSessionState

  it('starts that song', () => {
    const playAt = vi.spyOn(playbackSession, 'playAt').mockResolvedValue(undefined)
    render(<PlaybackNotices state={failed('i1')} queue={[ROW]} />)
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(playAt).toHaveBeenCalledWith('i1')
    playAt.mockRestore()
  })

  it.each([
    ['anything else failed', undefined],
    ['the song has left the queue', 'removed'],
  ])('shows only the message when %s', (_, retryItemId) => {
    render(<PlaybackNotices state={failed(retryItemId)} queue={[ROW]} />)
    expect(screen.getByRole('alert').textContent).toBe('실패')
    expect(screen.queryByRole('button')).toBeNull()
  })
})
