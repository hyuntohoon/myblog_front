// P5 — one failed read was kept for the life of the page.
import { beforeEach, expect, it, vi } from 'vitest'

const apiFetch = vi.hoisted(() => vi.fn())
vi.mock('./api', () => ({ apiFetch }))

const ROCK = { id: 'g1', slug: 'rock', label: 'Rock', album_count: 3 }
const OK = { ok: true, status: 200, json: async () => ({ genres: [ROCK] }) }

beforeEach(() => {
	vi.resetModules()
	apiFetch.mockReset().mockResolvedValueOnce(null).mockResolvedValue(OK)
})

it('reads the genre tree again after a failure, and only once after a success', async () => {
	const { fetchGenreTree } = await import('./genres')
	await expect(fetchGenreTree()).rejects.toThrow()
	await expect(fetchGenreTree()).resolves.toHaveLength(1)
	await fetchGenreTree()
	expect(apiFetch).toHaveBeenCalledTimes(2)
})

it('reads the genre roots again after a failure, and only once after a success', async () => {
	const { fetchGenreRoots } = await import('./genres')
	await expect(fetchGenreRoots()).rejects.toThrow()
	await expect(fetchGenreRoots()).resolves.toHaveLength(1)
	await fetchGenreRoots()
	expect(apiFetch).toHaveBeenCalledTimes(2)
})

it('resolves a genre label after an earlier failed lookup', async () => {
	const { resolveGenreSlug } = await import('./genres')
	await expect(resolveGenreSlug('Rock')).resolves.toBeNull()
	await expect(resolveGenreSlug('Rock')).resolves.toBe('rock')
})
