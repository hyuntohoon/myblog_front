// FIX-user-flow-state-consistency leg 4 — tracking an artist from the artist hub.
//
// The Release Radar could only be filled from inside /releases (preview a
// bucket, or import Spotify follows), so the page where a reader actually
// decides an artist matters had no way to say so. These pin the states that
// make the control honest rather than decorative: a failed read of "am I
// already tracking this?" must not be rendered as "no", and the daily add
// limit is not a generic failure.
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import TrackArtistButton from './TrackArtistButton'

const auth = vi.hoisted(() => ({ isLoggedIn: vi.fn(), goLogin: vi.fn() }))
const api = vi.hoisted(() => ({
	listTrackedArtists: vi.fn(),
	trackArtist: vi.fn(),
	untrackArtist: vi.fn(),
}))

vi.mock('@lib/auth', () => auth)
vi.mock('@lib/trackedArtists', () => api)

const TRACKED = [{ artist_id: 'artist-1', name: 'Miles Davis', photo_url: null, added_at: '2026-09-01T00:00:00Z' }]

function renderButton() {
	return render(<TrackArtistButton artistId="artist-1" name="Miles Davis" />)
}

beforeEach(() => {
	auth.isLoggedIn.mockReset().mockReturnValue(true)
	auth.goLogin.mockReset()
	api.listTrackedArtists.mockReset().mockResolvedValue([])
	api.trackArtist.mockReset().mockResolvedValue({ ok: true, added: 1, alreadyTracked: 0 })
	api.untrackArtist.mockReset().mockResolvedValue(true)
})

afterEach(() => {
	vi.clearAllMocks()
})

describe('track-artist button', () => {
	it('says why before sending a signed-out reader to login', () => {
		auth.isLoggedIn.mockReturnValue(false)
		renderButton()

		fireEvent.click(screen.getByRole('button', { name: '새 발매 모아 보기' }))
		expect(screen.getByRole('dialog', { name: '로그인하고 새 발매 모아 보기' })).toBeInTheDocument()
		expect(screen.getByText('회원 기능이에요. 로그인하면 이 페이지로 돌아와요.')).toBeInTheDocument()
		expect(auth.goLogin).not.toHaveBeenCalled()
		fireEvent.click(screen.getByRole('button', { name: '카카오로 계속하기' }))
		expect(auth.goLogin).toHaveBeenCalledWith(false, 'Kakao')
		expect(api.trackArtist).not.toHaveBeenCalled()
	})

	it('reflects an artist that is already tracked', async () => {
		api.listTrackedArtists.mockResolvedValue(TRACKED)
		renderButton()

		const btn = await screen.findByRole('button', { name: '모아 보는 중 ✓' })
		expect(btn).toHaveAttribute('aria-pressed', 'true')
	})

	it('tracks an untracked artist and says what happened', async () => {
		renderButton()

		const btn = await screen.findByRole('button', { name: '새 발매 모아 보기' })
		expect(btn).toHaveAttribute('aria-pressed', 'false')
		fireEvent.click(btn)

		await waitFor(() => {
			expect(screen.getByRole('button', { name: '모아 보는 중 ✓' })).toBeTruthy()
		})
		expect(api.trackArtist).toHaveBeenCalledWith('artist-1')
		expect(screen.getByRole('status').textContent).toBe('새 발매가 나오면 발매 레이더에 모아요.')
	})

	it('untracks a tracked artist', async () => {
		api.listTrackedArtists.mockResolvedValue(TRACKED)
		renderButton()

		fireEvent.click(await screen.findByRole('button', { name: '모아 보는 중 ✓' }))

		await waitFor(() => {
			expect(screen.getByRole('button', { name: '새 발매 모아 보기' })).toBeTruthy()
		})
		expect(api.untrackArtist).toHaveBeenCalledWith('artist-1')
		expect(screen.getByRole('status').textContent).toBe('모아 보기를 껐어요.')
	})

	it('names the daily limit rather than calling it a failure', async () => {
		api.trackArtist.mockResolvedValue({ ok: false, reason: 'limit' })
		renderButton()

		fireEvent.click(await screen.findByRole('button', { name: '새 발매 모아 보기' }))

		await waitFor(() => {
			expect(screen.getByRole('status').textContent).toBe('오늘은 더 추가할 수 없어요. 내일 다시 시도해 주세요.')
		})
		// the limit did not track the artist, so the control must not claim it did
		expect(screen.getByRole('button', { name: '새 발매 모아 보기' })).toHaveAttribute('aria-pressed', 'false')
	})

	it('says plainly that an add failed, or was not needed', async () => {
		api.trackArtist.mockResolvedValueOnce({ ok: false, reason: 'failed' })
		renderButton()

		fireEvent.click(await screen.findByRole('button', { name: '새 발매 모아 보기' }))
		expect(await screen.findByText('추가하지 못했어요. 잠시 후 다시 시도해 주세요.')).toBeInTheDocument()

		api.trackArtist.mockResolvedValueOnce({ ok: true, added: 0, alreadyTracked: 1 })
		fireEvent.click(screen.getByRole('button', { name: '새 발매 모아 보기' }))
		expect(await screen.findByText('이미 모아 보는 중이에요.')).toBeInTheDocument()
	})

	it('does not render a failed state read as "not tracked"', async () => {
		api.listTrackedArtists.mockResolvedValue(null)
		renderButton()

		await waitFor(() => {
			expect(screen.getByRole('status').textContent).toBe('모아 보는 중인지 확인하지 못했어요.')
		})
		expect(screen.getByRole('button', { name: '새 발매 모아 보기' })).toHaveAttribute('aria-pressed', 'false')
	})

	it('keeps the tracked state when untracking fails', async () => {
		api.listTrackedArtists.mockResolvedValue(TRACKED)
		api.untrackArtist.mockResolvedValue(false)
		renderButton()

		fireEvent.click(await screen.findByRole('button', { name: '모아 보는 중 ✓' }))

		await waitFor(() => {
			expect(screen.getByRole('status').textContent).toBe('끄지 못했어요. 잠시 후 다시 시도해 주세요.')
		})
		expect(screen.getByRole('button', { name: '모아 보는 중 ✓' })).toHaveAttribute('aria-pressed', 'true')
	})
})
