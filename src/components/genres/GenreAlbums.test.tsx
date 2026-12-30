import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GenreAlbums } from './GenreAlbums'

const { fetchGenreAlbums, openAlbum } = vi.hoisted(() => ({ fetchGenreAlbums: vi.fn(), openAlbum: vi.fn() }))
vi.mock('@lib/genres', () => ({ fetchGenreAlbums }))
vi.mock('@lib/entityLinks', async original => ({ ...await original<object>(), openAlbum }))

const album = (n: number, title = `앨범 ${n}`) => ({ id: `id-${n}`, title, cover_url: null, release_date: '2022-10-21', artist_names: ['가수', '둘째'] })
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => album(from + i))
const titles = () => screen.queryAllByText(/^앨범 \d+$/).map(el => el.textContent)
const moreButton = () => screen.queryByRole('button', { name: '앨범 더 보기' })

let arrive: () => void
beforeEach(() => {
	vi.stubGlobal('IntersectionObserver', class {
		constructor(fire: (entries: { isIntersecting: boolean }[]) => void) {
			arrive = () => act(() => fire([{ isIntersecting: true }]))
		}

		observe() {}
		disconnect() {}
	})
})
afterEach(() => {
	vi.unstubAllGlobals()
	vi.resetAllMocks()
})

describe('genre albums', () => {
	it('asks for nothing until it is near the screen', async () => {
		fetchGenreAlbums.mockResolvedValue({ items: range(1, 2), total: 2 })
		render(<GenreAlbums slug="pop" count={2} />)
		expect(fetchGenreAlbums).not.toHaveBeenCalled()
		arrive()
		await waitFor(() => expect(titles()).toEqual(['앨범 1', '앨범 2']))
		expect(fetchGenreAlbums).toHaveBeenCalledWith('pop', 8, 0)
		expect(moreButton()).toBeNull()
	})

	it('shows four, then the rest page by page until none is left', async () => {
		fetchGenreAlbums
			.mockResolvedValueOnce({ items: range(1, 8), total: 21 })
			.mockResolvedValueOnce({ items: range(9, 20), total: 21 })
			.mockResolvedValueOnce({ items: [album(21)], total: 21 })
		render(<GenreAlbums slug="pop" count={21} />)
		arrive()
		await waitFor(() => expect(titles()).toHaveLength(4))
		fireEvent.click(moreButton()!)
		await waitFor(() => expect(titles()).toHaveLength(20))
		expect(fetchGenreAlbums).toHaveBeenLastCalledWith('pop', 12, 8)
		fireEvent.click(moreButton()!)
		await waitFor(() => expect(titles()).toHaveLength(21))
		expect(fetchGenreAlbums).toHaveBeenLastCalledWith('pop', 12, 20)
		expect(moreButton()).toBeNull()
	})

	it('unfolds without a request when every album is already here', async () => {
		fetchGenreAlbums.mockResolvedValue({ items: range(1, 6), total: 6 })
		render(<GenreAlbums slug="pop" count={6} />)
		arrive()
		await waitFor(() => expect(titles()).toHaveLength(4))
		fireEvent.click(moreButton()!)
		expect(titles()).toHaveLength(6)
		expect(fetchGenreAlbums).toHaveBeenCalledTimes(1)
	})

	it('shows a release held under two ids once', async () => {
		fetchGenreAlbums.mockResolvedValue({ items: [album(1), album(2, '앨범 1'), album(3)], total: 3 })
		render(<GenreAlbums slug="pop" count={3} />)
		arrive()
		await waitFor(() => expect(titles()).toEqual(['앨범 1', '앨범 3']))
		expect(moreButton()).toBeNull()
	})

	it('offers a retry that continues where it failed', async () => {
		fetchGenreAlbums
			.mockRejectedValueOnce(new Error('503'))
			.mockResolvedValueOnce({ items: range(1, 8), total: 9 })
			.mockRejectedValueOnce(new Error('503'))
			.mockResolvedValueOnce({ items: [album(9)], total: 9 })
		render(<GenreAlbums slug="pop" count={9} />)
		arrive()
		fireEvent.click(await screen.findByRole('button', { name: '다시 시도' }))
		await waitFor(() => expect(titles()).toHaveLength(4))
		fireEvent.click(moreButton()!)
		fireEvent.click(await screen.findByRole('button', { name: '다시 시도' }))
		await waitFor(() => expect(titles()).toHaveLength(9))
		expect(fetchGenreAlbums).toHaveBeenLastCalledWith('pop', 12, 8)
	})

	it('opens the album window from a card', async () => {
		fetchGenreAlbums.mockResolvedValue({ items: [album(1)], total: 1 })
		render(<GenreAlbums slug="pop" count={1} />)
		arrive()
		fireEvent.click(await screen.findByRole('button', { name: /앨범 1.*(열기|보기)/ }))
		expect(openAlbum).toHaveBeenCalledWith(expect.objectContaining({ albumId: 'id-1', title: '앨범 1', artist: '가수, 둘째', year: 2022 }))
	})
})
