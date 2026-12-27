// FIX-user-flow-state-consistency leg 4 — /artist/[id] must not report a failed
// load as a missing artist.
//
// `getHero` has always distinguished 404 from a 5xx and from a transport error
// (status 0), and ArtistHub collapsed all three into 아티스트를 찾을 수 없습니다.
// Same shape as the /search defect leg 3 fixed: the distinction was computed and
// then dropped. Found by opening the page in a browser, where the hub rendered
// "not found" for an artist that plainly exists.
import type { ArtistHeroResult } from '../../scripts/write/artistApi'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ArtistHub from './ArtistHub'

const api = vi.hoisted(() => ({
	fetchArtistHero: vi.fn(),
	fetchArtistAlbums: vi.fn(),
	fetchArtistTopTracks: vi.fn(),
}))

vi.mock('../../scripts/write/artistApi', () => api)
vi.mock('@lib/auth', () => ({ isLoggedIn: () => false, goLogin: vi.fn() }))
vi.mock('@lib/trackedArtists', () => ({
	listTrackedArtists: vi.fn().mockResolvedValue([]),
	trackArtist: vi.fn(),
	untrackArtist: vi.fn(),
}))

const HERO = {
	ok: true,
	hero: {
		id: 'artist-1',
		name: '100 gecs',
		photo_url: null,
		genres: [],
		catalog_genres: [],
		album_count: 3,
		track_count: 20,
		followers: null,
		popularity: null,
		spotify_url: null,
	},
} as unknown as ArtistHeroResult

function renderHub() {
	return render(<ArtistHub artistId="artist-1" name="100 gecs" reviews={[]} reviewedAlbumIds={[]} />)
}

beforeEach(() => {
	api.fetchArtistHero.mockReset()
	api.fetchArtistAlbums.mockReset().mockResolvedValue([])
	api.fetchArtistTopTracks.mockReset().mockResolvedValue([])
})

afterEach(() => {
	vi.clearAllMocks()
})

describe('artist hub load failure', () => {
	it('says the artist is missing only on a real 404', async () => {
		api.fetchArtistHero.mockResolvedValue({ ok: false, status: 404 })
		renderHub()

		await screen.findByText('없는 아티스트예요.')
		expect(screen.queryByText('불러오지 못했어요.')).toBeNull()
		// ...and offers the 404 page's two ways on
		expect(screen.getByRole('link', { name: '홈으로' })).toHaveAttribute('href', '/')
		expect(screen.getByRole('link', { name: '앨범·아티스트 검색' })).toHaveAttribute('href', '/search/')
	})

	it('says the load failed on a server error', async () => {
		api.fetchArtistHero.mockResolvedValue({ ok: false, status: 503 })
		renderHub()

		await screen.findByText('불러오지 못했어요.')
		expect(screen.queryByText('없는 아티스트예요.')).toBeNull()
	})

	it('says the load failed on a transport error', async () => {
		api.fetchArtistHero.mockResolvedValue({ ok: false, status: 0 })
		renderHub()

		await screen.findByText('불러오지 못했어요.')
		expect(screen.queryByText('없는 아티스트예요.')).toBeNull()
	})

	it('retries the load and recovers the hub', async () => {
		api.fetchArtistHero
			.mockResolvedValueOnce({ ok: false, status: 0 })
			.mockResolvedValue(HERO)
		renderHub()

		fireEvent.click(await screen.findByRole('button', { name: '다시 시도' }))

		await waitFor(() => {
			expect(screen.getByRole('heading', { name: '100 gecs', level: 1 })).toBeTruthy()
		})
		expect(api.fetchArtistHero).toHaveBeenCalledTimes(2)
	})

	it('says the album list failed rather than that there are no albums, and retries', async () => {
		api.fetchArtistHero.mockResolvedValue(HERO)
		api.fetchArtistAlbums.mockRejectedValueOnce(new Error('HTTP 503'))
		renderHub()

		fireEvent.click(await screen.findByRole('button', { name: '다시 시도' }))
		expect(await screen.findByText('앨범이 없어요.')).toBeInTheDocument()
		expect(screen.queryByText('불러오지 못했어요.')).toBeNull()
		expect(api.fetchArtistAlbums).toHaveBeenCalledTimes(2)
	})

	it('keeps the artist on screen when only the album list fails', async () => {
		api.fetchArtistHero.mockResolvedValue(HERO)
		api.fetchArtistAlbums.mockRejectedValue(new Error('HTTP 503'))
		renderHub()

		expect(await screen.findByText('불러오지 못했어요.')).toBeInTheDocument()
		expect(screen.queryByText('앨범이 없어요.')).toBeNull()
		expect(screen.getByText('앨범 3')).toBeInTheDocument()
	})
})
