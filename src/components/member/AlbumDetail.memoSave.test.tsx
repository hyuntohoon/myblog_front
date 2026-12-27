// What the memo window sends to the server, and when: the memo, and the one-line comment.
import type { BoardBucket } from '@lib/buckets'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { updateBucketItemMemo } from '@lib/buckets'
import { bucketStore } from '@lib/pocketBuckit/bucketStore'
import { fetchMyAlbumStates, putMyAlbumState } from '../album/reviews.api'
import { AlbumDetail } from './AlbumDetail'

vi.mock('@lib/albumDetail', () => ({
	getCachedAlbumDetail: () => null,
	fetchAlbumDetail: () => new Promise(() => {}),
}))
vi.mock('@lib/buckets', async importOriginal => ({
	...(await importOriginal<typeof import('@lib/buckets')>()),
	updateBucketItemMemo: vi.fn(),
}))
vi.mock('../album/reviews.api', () => ({
	fetchMyAlbumStates: vi.fn(),
	putMyAlbumState: vi.fn(),
	RATING_COMMENT_MAX: 60,
	RatingRateLimitError: class RatingRateLimitError extends Error {},
}))

const STATE = { album_id: 'album-1', rating: 4, comment: '', review_candidate: false, created_at: '', updated_at: '' }

function openMemo(bucketId = 'bucket-1', isOwner = false) {
	return render(
		<AlbumDetail
			album={{ album: 'Kind of Blue', artist: 'Miles Davis', albumId: 'album-1', writable: true, bucketId, itemId: 'item-1', note: '처음 메모' }}
			isOwner={isOwner}
			reviews={[]}
			onClose={() => {}}
		/>,
	)
}

const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms))
const type = (name: string, value: string) => fireEvent.change(screen.getByRole('textbox', { name }), { target: { value } })

beforeEach(() => {
	vi.useFakeTimers()
	vi.clearAllMocks()
	window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })
	vi.mocked(updateBucketItemMemo).mockResolvedValue()
	vi.mocked(fetchMyAlbumStates).mockResolvedValue([STATE])
	vi.mocked(putMyAlbumState).mockImplementation(async (_id, changes) => ({ ...STATE, ...changes }) as typeof STATE)
})
afterEach(() => {
	vi.useRealTimers()
})

describe('memo autosave', () => {
	it('sends an edit that goes back to the memo the window opened with', async () => {
		openMemo()
		type('메모', '고친 메모')
		await settle(650)
		type('메모', '처음 메모')
		await settle(650)

		expect(vi.mocked(updateBucketItemMemo).mock.calls.map(c => c[2])).toEqual([{ note: '고친 메모' }, { note: '처음 메모' }])
	})

	it('keeps the shared bucket tree current, which a later remove takes the memo from', async () => {
		bucketStore.setTree([{ id: 'bucket-1', name: 'A', albums: [{ itemId: 'item-1', albumId: 'album-1', note: '처음 메모' }], children: [] } as unknown as BoardBucket])
		openMemo()
		type('메모', '고친 메모')
		await settle(650)
		expect(bucketStore.getTree()[0].albums[0].note).toBe('고친 메모')
	})

	it('offers no memo for an album that is in no bucket, and still offers the rating', async () => {
		openMemo('__rating_done__')
		await settle()

		expect(screen.queryByRole('textbox', { name: '메모' })).toBeNull()
		expect(screen.queryByRole('switch')).toBeNull()
		expect(screen.getByRole('textbox', { name: '한 줄 감상' })).toBeInTheDocument()
	})
})

describe('one-line comment', () => {
	it('is sent when the window closes before the debounce', async () => {
		const { unmount } = openMemo()
		await settle()
		type('한 줄 감상', '밤에 듣기 좋다')
		unmount()

		expect(putMyAlbumState).toHaveBeenCalledExactlyOnceWith('album-1', { comment: '밤에 듣기 좋다' })
	})

	it('keeps what was typed while an earlier save was on its way', async () => {
		let finish!: () => void
		vi.mocked(putMyAlbumState).mockReturnValueOnce(new Promise((resolve) => {
			finish = () => resolve({ ...STATE, comment: '밤에' })
		}))
		openMemo()
		await settle()
		type('한 줄 감상', '밤에')
		await settle(650)
		type('한 줄 감상', '밤에 듣기 좋다')
		finish()
		await settle()
		expect(screen.getByRole('textbox', { name: '한 줄 감상' })).toHaveValue('밤에 듣기 좋다')

		await settle(650)
		expect(putMyAlbumState).toHaveBeenLastCalledWith('album-1', { comment: '밤에 듣기 좋다' })
	})
})
