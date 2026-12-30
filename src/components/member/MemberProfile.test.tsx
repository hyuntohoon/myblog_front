import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
	fetchMemberProfile: vi.fn(),
	fetchMemberNowPlaying: vi.fn(),
	fetchMyReratings: vi.fn(),
	cancelRerating: vi.fn(),
	getMe: vi.fn(),
}))

vi.mock('@lib/auth', () => ({ isLoggedIn: () => true, goLogin: vi.fn() }))
vi.mock('./me.api', () => ({ getMe: api.getMe }))
vi.mock('../album/reviews.api', () => ({
	RATING_COMMENT_MAX: 60,
	RatingRateLimitError: class RatingRateLimitError extends Error {},
	fetchMemberProfile: api.fetchMemberProfile,
	fetchMemberNowPlaying: api.fetchMemberNowPlaying,
	putMyAlbumState: vi.fn(),
}))
vi.mock('../album/reratings.api', () => ({
	fetchMyReratings: api.fetchMyReratings,
	startRerating: vi.fn(),
	cancelRerating: api.cancelRerating,
}))

const { ENT_ALBUM_STATE_CHANGED } = await import('@lib/entityEvents')
const { default: MemberProfile } = await import('./MemberProfile')

const HANDLE = 'park'
const RATING = {
	id: 'rating-1',
	album_id: 'album-1',
	album_title: 'Kind of Blue',
	album_cover_url: null,
	artist_id: null,
	artist_name: 'Miles Davis',
	rating: 4.5,
	comment: null,
	created_at: '2026-08-01T00:00:00Z',
}
const PROFILE_WITH_RATING = {
	handle: HANDLE,
	display_name: 'Park',
	avatar_url: null,
	review_count: 1,
	reviews: [RATING],
	reratings: [],
}
const PROFILE_WITHOUT_RATING = {
	...PROFILE_WITH_RATING,
	review_count: 0,
	reviews: [],
}
const PROFILE_RERATING = {
	...PROFILE_WITHOUT_RATING,
	reratings: [{
		album_id: 'album-1',
		album_title: 'Kind of Blue',
		album_cover_url: null,
		artist_id: null,
		artist_name: 'Miles Davis',
		created_at: '2026-08-20T00:00:00Z',
	}],
}

// MemberProfile attaches its ENT_ALBUM_STATE_CHANGED listener in a passive effect
// that runs after the commit rendering the dashboard nav, and React 19 schedules
// that effect outside act(). findBy* can resolve before it runs (RTL waits one
// setTimeout(0), which loses to React's scheduler under load), so a test that
// dispatches the event -- or relies on this root consuming its own forwarded
// event -- must first see the listener attached. Watching addEventListener is the
// observable form of "the effect ran"; act() does not flush it.
let addListener: ReturnType<typeof vi.spyOn>
let mountedAt = 0

function renderProfile() {
	mountedAt = addListener.mock.calls.length
	return render(<MemberProfile handle={HANDLE} />)
}

async function untilSelfViewSettled() {
	await screen.findByRole('navigation', { name: '내 대시보드' })
	await waitFor(() => expect(
		addListener.mock.calls.slice(mountedAt).some(([type]) => type === ENT_ALBUM_STATE_CHANGED),
	).toBe(true))
}

beforeEach(() => {
	vi.clearAllMocks()
	// clearAllMocks keeps queued mock*Once implementations; a test that fails
	// before consuming its own would hand them to the next test.
	api.fetchMemberProfile.mockReset()
	addListener = vi.spyOn(window, 'addEventListener')
	api.fetchMemberNowPlaying.mockResolvedValue(null)
	api.fetchMyReratings.mockResolvedValue([])
	api.cancelRerating.mockResolvedValue(false)
	api.getMe.mockResolvedValue({ handle: HANDLE })
})

afterEach(() => {
	addListener.mockRestore()
})

describe('memberProfile album-state synchronization', () => {
	it('refetches the self profile when an external event clears a rating', async () => {
		api.fetchMemberProfile
			.mockResolvedValueOnce(PROFILE_WITH_RATING)
			.mockResolvedValueOnce(PROFILE_WITHOUT_RATING)
		renderProfile()

		await waitFor(() => expect(screen.getByText((_text, node) =>
			node?.classList.contains('mono') === true && node.textContent?.includes('1개 평가') === true,
		)).toBeInTheDocument())
		await untilSelfViewSettled()

		window.dispatchEvent(new CustomEvent(ENT_ALBUM_STATE_CHANGED, {
			detail: { albumId: 'album-1', rating: null },
		}))

		await waitFor(() => expect(api.fetchMemberProfile).toHaveBeenCalledTimes(2))
		await waitFor(() => expect(screen.getByText((_text, node) =>
			node?.classList.contains('mono') === true && node.textContent?.includes('0개 평가') === true,
		)).toBeInTheDocument())
	})

	it('drops an older profile refetch that resolves after a newer event', async () => {
		let resolveOlder!: (value: typeof PROFILE_WITH_RATING) => void
		let resolveNewer!: (value: typeof PROFILE_WITHOUT_RATING) => void
		api.fetchMemberProfile
			.mockResolvedValueOnce(PROFILE_WITH_RATING)
			.mockImplementationOnce(() => new Promise((resolve) => { resolveOlder = resolve }))
			.mockImplementationOnce(() => new Promise((resolve) => { resolveNewer = resolve }))
		renderProfile()

		await untilSelfViewSettled()
		window.dispatchEvent(new CustomEvent(ENT_ALBUM_STATE_CHANGED, {
			detail: { albumId: 'album-1', rating: 4 },
		}))
		window.dispatchEvent(new CustomEvent(ENT_ALBUM_STATE_CHANGED, {
			detail: { albumId: 'album-1', rating: null },
		}))
		await waitFor(() => expect(api.fetchMemberProfile).toHaveBeenCalledTimes(3))

		resolveNewer(PROFILE_WITHOUT_RATING)
		await waitFor(() => expect(screen.getByText((_text, node) =>
			node?.classList.contains('mono') === true && node.textContent?.includes('0개 평가') === true,
		)).toBeInTheDocument())
		resolveOlder(PROFILE_WITH_RATING)
		await Promise.resolve()

		expect(screen.getByText((_text, node) =>
			node?.classList.contains('mono') === true && node.textContent?.includes('0개 평가') === true,
		)).toBeInTheDocument()
	})

	it('forwards a confirmed cancel immediately and offers retry when the profile read fails', async () => {
		let resolveRetry!: (value: typeof PROFILE_WITH_RATING) => void
		api.fetchMemberProfile
			.mockResolvedValueOnce(PROFILE_RERATING)
			.mockRejectedValueOnce(new Error('HTTP 503'))
			.mockImplementationOnce(() => new Promise((resolve) => { resolveRetry = resolve }))
		api.fetchMyReratings.mockResolvedValue([{
			album_id: 'album-1',
			album_title: 'Kind of Blue',
			previous_rating: 4.5,
			created_at: '2026-08-20T00:00:00Z',
		}])
		api.cancelRerating.mockResolvedValue(true)
		const events: Array<{ albumId: string, rating: number | null }> = []
		const capture = (event: Event) => events.push((event as CustomEvent).detail)
		window.addEventListener(ENT_ALBUM_STATE_CHANGED, capture)

		try {
			renderProfile()
			await untilSelfViewSettled()
			await screen.findByText('이전 4.5')

			fireEvent.click(screen.getByRole('button', { name: '재평가 취소' }))

			expect(await screen.findByRole('alert')).toHaveTextContent('재평가는 취소했어요. 목록은 불러오지 못했어요.')
			expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument()
			expect(screen.queryByText('Kind of Blue')).not.toBeInTheDocument()
			expect(events).toEqual([{ albumId: 'album-1', rating: 4.5 }])
			// One initial read plus one confirmation read: the locally forwarded
			// event is suppressed in this root instead of triggering a third fetch.
			expect(api.fetchMemberProfile).toHaveBeenCalledTimes(2)

			const retry = screen.getByRole('button', { name: '다시 시도' })
			fireEvent.click(retry)
			fireEvent.click(retry)
			expect(retry).toBeDisabled()
			expect(retry).toHaveTextContent('확인 중…')
			expect(api.fetchMemberProfile).toHaveBeenCalledTimes(3)

			resolveRetry(PROFILE_WITH_RATING)
			await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
			expect(events).toEqual([{ albumId: 'album-1', rating: 4.5 }])
		}
		finally {
			window.removeEventListener(ENT_ALBUM_STATE_CHANGED, capture)
		}
	})

	it('forwards the restored rating from the confirmation response when the private score is unavailable', async () => {
		api.fetchMemberProfile
			.mockResolvedValueOnce(PROFILE_RERATING)
			.mockResolvedValueOnce(PROFILE_WITH_RATING)
		api.cancelRerating.mockResolvedValue(true)
		const events: Array<{ albumId: string, rating: number | null }> = []
		const capture = (event: Event) => events.push((event as CustomEvent).detail)
		window.addEventListener(ENT_ALBUM_STATE_CHANGED, capture)

		try {
			renderProfile()
			await untilSelfViewSettled()
			fireEvent.click(screen.getByRole('button', { name: '재평가 취소' }))

			await waitFor(() => expect(events).toEqual([{ albumId: 'album-1', rating: 4.5 }]))
			expect(screen.queryByRole('alert')).not.toBeInTheDocument()
			// The forwarded local event is consumed by this root rather than
			// starting a redundant third profile request.
			expect(api.fetchMemberProfile).toHaveBeenCalledTimes(2)
		}
		finally {
			window.removeEventListener(ENT_ALBUM_STATE_CHANGED, capture)
		}
	})

	it('serializes cancellations so one album cannot hide another album confirmation failure', async () => {
		const secondRating = {
			...RATING,
			id: 'rating-2',
			album_id: 'album-2',
			album_title: 'Blue Train',
			rating: 3.5,
		}
		const profileAfterFirst = {
			...PROFILE_WITH_RATING,
			reratings: [{
				album_id: 'album-2',
				album_title: 'Blue Train',
				album_cover_url: null,
				artist_id: null,
				artist_name: 'John Coltrane',
				created_at: '2026-08-21T00:00:00Z',
			}],
		}
		const profileWithTwoReratings = {
			...PROFILE_WITHOUT_RATING,
			reratings: [
				...PROFILE_RERATING.reratings,
				{
					album_id: 'album-2',
					album_title: 'Blue Train',
					album_cover_url: null,
					artist_id: null,
					artist_name: 'John Coltrane',
					created_at: '2026-08-21T00:00:00Z',
				},
			],
		}
		const profileAfterBoth = {
			...PROFILE_WITH_RATING,
			review_count: 2,
			reviews: [RATING, secondRating],
		}
		let resolveFirst!: (value: typeof profileAfterFirst) => void
		let resolveSecond!: (value: typeof profileAfterBoth) => void
		api.fetchMemberProfile
			.mockResolvedValueOnce(profileWithTwoReratings)
			.mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve }))
			.mockImplementationOnce(() => new Promise((resolve) => { resolveSecond = resolve }))
		api.cancelRerating.mockResolvedValue(true)
		const events: Array<{ albumId: string, rating: number | null }> = []
		const capture = (event: Event) => events.push((event as CustomEvent).detail)
		window.addEventListener(ENT_ALBUM_STATE_CHANGED, capture)

		try {
			renderProfile()
			await untilSelfViewSettled()
			const firstCancel = await screen.findAllByRole('button', { name: '재평가 취소' })
			fireEvent.click(firstCancel[0])
			await waitFor(() => expect(api.fetchMemberProfile).toHaveBeenCalledTimes(2))
			const secondCancel = screen.getByRole('button', { name: '재평가 취소' })
			expect(secondCancel).toBeDisabled()
			fireEvent.click(secondCancel)
			expect(api.fetchMemberProfile).toHaveBeenCalledTimes(2)

			resolveFirst(profileAfterFirst)
			await waitFor(() => expect(secondCancel).toBeEnabled())
			expect(events).toEqual([{ albumId: 'album-1', rating: 4.5 }])

			fireEvent.click(secondCancel)
			await waitFor(() => expect(api.fetchMemberProfile).toHaveBeenCalledTimes(3))
			resolveSecond(profileAfterBoth)
			await waitFor(() => expect(events).toEqual([
				{ albumId: 'album-1', rating: 4.5 },
				{ albumId: 'album-2', rating: 3.5 },
			]))

			expect(screen.getByText('Kind of Blue')).toBeInTheDocument()
			expect(screen.getByText('Blue Train')).toBeInTheDocument()
			expect(screen.queryByRole('alert')).not.toBeInTheDocument()
		}
		finally {
			window.removeEventListener(ENT_ALBUM_STATE_CHANGED, capture)
		}
	})
})

describe('memberProfile 평가 rows on the canonical album card (front audit S1)', () => {
	it('renders each rating as an AlbumCard row with ＋, and keeps edit controls outside the card', async () => {
		api.fetchMemberProfile.mockResolvedValue({ ...PROFILE_WITH_RATING, reviews: [{ ...RATING, comment: '좋다' }] })
		renderProfile()
		await untilSelfViewSettled()

		const add = await screen.findByRole('button', { name: 'Kind of Blue 버킷에 담기' })
		const card = add.closest('.album-card')!
		expect(card).toHaveAttribute('data-album-card-layout', 'row')
		expect(card.querySelector('.stars')).not.toBeNull()

		const edit = screen.getByRole('button', { name: '수정' })
		expect(edit.closest('.album-card')).toBeNull()
		fireEvent.click(edit)
		for (const input of document.querySelectorAll('input, textarea'))
			expect(input.closest('.album-card')).toBeNull()
		// The stars hide while the edit panel holds the score.
		expect(card.querySelector('.stars')).toBeNull()
	})

	it('renders 재평가 중 rows as AlbumCard rows with 재평가 취소 outside the card', async () => {
		api.fetchMemberProfile.mockResolvedValue(PROFILE_RERATING)
		renderProfile()
		await untilSelfViewSettled()

		const cancel = await screen.findByRole('button', { name: '재평가 취소' })
		expect(cancel.closest('.album-card')).toBeNull()
		expect(screen.getByRole('button', { name: 'Kind of Blue 버킷에 담기' }).closest('.album-card')).not.toBeNull()
	})
})

describe('memberProfile load failure', () => {
	it('says the member is missing only when the API says so', async () => {
		api.fetchMemberProfile.mockResolvedValue(null)
		renderProfile()

		expect(await screen.findByText('없는 회원이에요.')).toBeInTheDocument()
		expect(screen.queryByText('불러오지 못했어요.')).not.toBeInTheDocument()
	})

	it('says the load failed and retries when the read fails', async () => {
		api.fetchMemberProfile.mockRejectedValueOnce(new Error('HTTP 503')).mockResolvedValue(PROFILE_WITH_RATING)
		renderProfile()

		expect(await screen.findByText('불러오지 못했어요.')).toBeInTheDocument()
		expect(screen.queryByText('없는 회원이에요.')).not.toBeInTheDocument()

		fireEvent.click(screen.getByRole('button', { name: '다시 시도' }))
		expect(await screen.findByText('Kind of Blue')).toBeInTheDocument()
		expect(screen.queryByText('불러오지 못했어요.')).not.toBeInTheDocument()
	})

	it('says so when 재평가 취소 fails', async () => {
		api.fetchMemberProfile.mockResolvedValue(PROFILE_RERATING)
		renderProfile()
		await untilSelfViewSettled()

		fireEvent.click(await screen.findByRole('button', { name: '재평가 취소' }))

		expect(await screen.findByRole('alert')).toHaveTextContent('재평가를 취소하지 못했어요.')
		expect(screen.getByText('Kind of Blue')).toBeInTheDocument()
	})
})
