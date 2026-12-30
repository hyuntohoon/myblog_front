import { afterEach, expect, it, vi } from 'vitest'
import { fetchArtistAlbums } from './artistApi'

afterEach(() => vi.unstubAllGlobals())

it.each([
	['a server error', () => Promise.resolve({ ok: false, status: 503 })],
	['a transport error', () => Promise.reject(new TypeError('Failed to fetch'))],
])('reads %s as [] unless the caller asks for the failure', async (_label, answer) => {
	vi.stubGlobal('fetch', vi.fn(answer))
	await expect(fetchArtistAlbums('artist-1')).resolves.toEqual([])
	await expect(fetchArtistAlbums('artist-1', 24, { throwOnError: true })).rejects.toThrow()
})
