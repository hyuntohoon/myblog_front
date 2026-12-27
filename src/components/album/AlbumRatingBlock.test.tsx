import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
	fetchAlbumReviews: vi.fn(),
	fetchMyAlbumStates: vi.fn(),
	fetchMyHandle: vi.fn(),
	putMyAlbumState: vi.fn(),
	deleteMyReview: vi.fn(),
	notifyAlbumStateChanged: vi.fn(),
	fetchMyReratings: vi.fn(),
	cancelRerating: vi.fn(),
}))

vi.mock('@lib/auth', () => ({ isLoggedIn: () => true, goLogin: vi.fn() }))
vi.mock('@lib/owner', () => ({ isOwnerUser: () => Promise.resolve(false) }))
vi.mock('@lib/member', () => ({ isPlaceholderIdentity: () => false }))
vi.mock('@lib/entityEvents', () => ({ notifyAlbumStateChanged: api.notifyAlbumStateChanged }))
vi.mock('../member/ui', () => ({ Stars: () => <span data-testid="stars" /> }))
vi.mock('./HalfStarInput', () => ({ default: () => <span data-testid="star-input" /> }))
vi.mock('./reratings.api', () => ({
	fetchMyReratings: api.fetchMyReratings,
	startRerating: vi.fn(),
	cancelRerating: api.cancelRerating,
}))
vi.mock('./reviews.api', () => ({
	RATING_COMMENT_MAX: 60,
	RatingRateLimitError: class RatingRateLimitError extends Error {},
	fetchAlbumReviews: api.fetchAlbumReviews,
	fetchMyAlbumStates: api.fetchMyAlbumStates,
	fetchMyHandle: api.fetchMyHandle,
	putMyAlbumState: api.putMyAlbumState,
	deleteMyReview: api.deleteMyReview,
	putAlbumBestNew: vi.fn(),
}))

const { default: AlbumRatingBlock } = await import('./AlbumRatingBlock')

const ALBUM = 'album-1'
const REVIEW = {
	id: 'rating-1',
	album_id: ALBUM,
	rating: 4,
	comment: 'before',
	created_at: '2026-08-01T00:00:00Z',
	author: { handle: 'park', display_name: 'Park' },
}
const STATE = { album_id: ALBUM, rating: 4, comment: 'before', review_candidate: true }

function aggregate(reviews = [REVIEW]) {
	return { average: reviews.length ? 4 : null, count: reviews.length, best_new: false, reviews }
}

async function mountWithExistingRating() {
	api.fetchAlbumReviews.mockResolvedValue(aggregate())
	api.fetchMyAlbumStates.mockResolvedValue([STATE])
	api.fetchMyHandle.mockResolvedValue('park')
	render(<AlbumRatingBlock albumId={ALBUM} />)
	await screen.findByRole('button', { name: '수정' })
}

beforeEach(() => {
	vi.clearAllMocks()
	api.fetchAlbumReviews.mockResolvedValue(aggregate([]))
	api.fetchMyAlbumStates.mockResolvedValue([])
	api.fetchMyHandle.mockResolvedValue('park')
	api.fetchMyReratings.mockResolvedValue([])
})

describe('albumRatingBlock confirmed mutations', () => {
	it('keeps the editor open, shows an error, and emits no event when delete fails', async () => {
		api.deleteMyReview.mockRejectedValue(new Error('failed'))
		await mountWithExistingRating()

		fireEvent.click(screen.getByRole('button', { name: '삭제' }))

		expect(await screen.findByText('삭제하지 못했어요. 다시 시도해 주세요.')).toBeInTheDocument()
		expect(screen.getByRole('button', { name: '수정' })).toBeInTheDocument()
		expect(api.notifyAlbumStateChanged).not.toHaveBeenCalled()
	})

	it('emits the stored rating only after save succeeds', async () => {
		api.putMyAlbumState.mockResolvedValue({ ...STATE, rating: 4.5, comment: null })
		render(<AlbumRatingBlock albumId={ALBUM} />)

		fireEvent.click(await screen.findByRole('button', { name: '평가 남기기' }))
		fireEvent.click(screen.getByRole('button', { name: '저장' }))

		await waitFor(() => expect(api.notifyAlbumStateChanged).toHaveBeenCalledWith({
			albumId: ALBUM,
			reviewCandidate: true,
			rating: 4.5,
		}))
	})

	it('emits rating null only after delete succeeds', async () => {
		api.deleteMyReview.mockResolvedValue(true)
		api.fetchAlbumReviews.mockResolvedValueOnce(aggregate()).mockResolvedValueOnce(aggregate([]))
		api.fetchMyAlbumStates.mockResolvedValue([STATE])
		api.fetchMyHandle.mockResolvedValue('park')
		render(<AlbumRatingBlock albumId={ALBUM} />)

		fireEvent.click(await screen.findByRole('button', { name: '삭제' }))

		await waitFor(() => expect(api.notifyAlbumStateChanged).toHaveBeenCalledWith({
			albumId: ALBUM,
			rating: null,
		}))
	})
})

// Audit #8 — one rater used to read the same score three times.
describe('albumRatingBlock review list', () => {
	const OTHER = { ...REVIEW, id: 'rating-2', author: { handle: 'other', display_name: 'Other' } }

	it('lists other members but not my own row, which 내 평가 already shows', async () => {
		api.fetchAlbumReviews.mockResolvedValue(aggregate([REVIEW, OTHER]))
		api.fetchMyAlbumStates.mockResolvedValue([STATE])
		render(<AlbumRatingBlock albumId={ALBUM} />)

		await screen.findByRole('button', { name: '수정' })
		expect(await screen.findByRole('link', { name: 'Other' })).toBeInTheDocument()
		expect(screen.queryByRole('link', { name: 'Park' })).not.toBeInTheDocument()
	})

	it('keeps every row, mine included, if the handle cannot be matched', async () => {
		api.fetchAlbumReviews.mockResolvedValue(aggregate([REVIEW, OTHER]))
		api.fetchMyHandle.mockResolvedValue(null)
		render(<AlbumRatingBlock albumId={ALBUM} />)

		expect(await screen.findByRole('link', { name: 'Park' })).toBeInTheDocument()
		expect(screen.getByRole('link', { name: 'Other' })).toBeInTheDocument()
	})

	it('stays deduped while my rating is being edited', async () => {
		await mountWithExistingRating()
		fireEvent.click(screen.getByRole('button', { name: '수정' }))
		expect(screen.queryByRole('link', { name: 'Park' })).not.toBeInTheDocument()
	})
})

// P1 — 평가 남기기 used to open an empty editor before (or without) my own 평가,
// and 저장 then replaced the stored comment with null.
describe('albumRatingBlock own rating not known yet', () => {
	it('offers no editor until my own rating has been read', async () => {
		let resolveStates!: (states: typeof STATE[]) => void
		api.fetchAlbumReviews.mockResolvedValue(aggregate())
		api.fetchMyAlbumStates.mockImplementation(() => new Promise((resolve) => {
			resolveStates = resolve
		}))
		render(<AlbumRatingBlock albumId={ALBUM} />)

		expect(await screen.findByRole('button', { name: '불러오는 중…' })).toBeDisabled()
		await waitFor(() => expect(api.fetchMyHandle).toHaveBeenCalled())
		expect(screen.queryByRole('button', { name: '평가 남기기' })).not.toBeInTheDocument()

		resolveStates([STATE])
		fireEvent.click(await screen.findByRole('button', { name: '수정' }))
		expect(screen.getByRole('textbox')).toHaveValue('before')
	})

	it('says the read failed and retries instead of opening an empty editor', async () => {
		api.fetchAlbumReviews.mockResolvedValue(aggregate())
		api.fetchMyAlbumStates.mockRejectedValueOnce(new Error('HTTP 503')).mockResolvedValue([STATE])
		render(<AlbumRatingBlock albumId={ALBUM} />)

		expect(await screen.findByText('내 평가를 불러오지 못했어요.')).toBeInTheDocument()
		expect(screen.queryByRole('button', { name: '평가 남기기' })).not.toBeInTheDocument()

		fireEvent.click(screen.getByRole('button', { name: '다시 시도' }))
		fireEvent.click(await screen.findByRole('button', { name: '수정' }))
		expect(screen.getByRole('textbox')).toHaveValue('before')
		expect(screen.queryByText('내 평가를 불러오지 못했어요.')).not.toBeInTheDocument()
	})

	it('keeps the stored comment in the editor when only the handle read fails', async () => {
		api.fetchAlbumReviews.mockResolvedValue(aggregate())
		api.fetchMyAlbumStates.mockResolvedValue([STATE])
		api.fetchMyHandle.mockResolvedValue(null)
		api.putMyAlbumState.mockResolvedValue(STATE)
		render(<AlbumRatingBlock albumId={ALBUM} />)

		fireEvent.click(await screen.findByRole('button', { name: '수정' }))
		fireEvent.click(screen.getByRole('button', { name: '저장' }))
		await waitFor(() => expect(api.putMyAlbumState).toHaveBeenCalledWith(ALBUM, { rating: 4, comment: 'before' }))
	})
})

describe('albumRatingBlock 재평가 strip', () => {
	const RERATING = { album_id: ALBUM, album_title: 'Kind of Blue', previous_rating: 4.5, created_at: '2026-08-20T00:00:00Z' }

	it('goes away once a new rating is saved', async () => {
		api.fetchMyReratings.mockResolvedValue([RERATING])
		api.putMyAlbumState.mockResolvedValue({ ...STATE, comment: null })
		render(<AlbumRatingBlock albumId={ALBUM} />)
		await screen.findByText('재평가 중')

		fireEvent.click(await screen.findByRole('button', { name: '평가 남기기' }))
		fireEvent.click(screen.getByRole('button', { name: '저장' }))

		await screen.findByRole('button', { name: '수정' })
		expect(screen.queryByText('재평가 중')).not.toBeInTheDocument()
	})

	it('does not offer an empty editor when the restored rating cannot be read', async () => {
		api.fetchMyReratings.mockResolvedValue([RERATING])
		api.cancelRerating.mockResolvedValue(true)
		api.fetchMyAlbumStates.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('HTTP 503'))
		render(<AlbumRatingBlock albumId={ALBUM} />)
		await screen.findByRole('button', { name: '평가 남기기' })

		fireEvent.click(await screen.findByRole('button', { name: '재평가 취소' }))

		expect(await screen.findByText('내 평가를 불러오지 못했어요.')).toBeInTheDocument()
		expect(screen.queryByRole('button', { name: '평가 남기기' })).not.toBeInTheDocument()
		expect(api.notifyAlbumStateChanged).toHaveBeenCalledWith({ albumId: ALBUM, rating: 4.5 })
	})
})
