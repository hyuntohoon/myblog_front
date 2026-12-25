import { ENT_OPEN_ALBUM } from '@lib/entityEvents'
import { afterEach, expect, it, vi } from 'vitest'
import { openReleased } from './releaseShared'

const release = (spotifyId: string) => ({ artist_id: 'ar-1', artist_name: 'Nobuhle', release_date: '2026-12-04', release_type: 'album', sources: ['spotify'], spotify_album_id: spotifyId, status: 'released', title: 'Bayede' } as unknown as Parameters<typeof openReleased>[0])

async function openedWith(spotifyId: string, answer: () => Promise<unknown>) {
	const seen = vi.fn()
	vi.stubGlobal('fetch', vi.fn(answer))
	window.addEventListener(ENT_OPEN_ALBUM, e => seen((e as CustomEvent).detail), { once: true })
	await openReleased(release(spotifyId))
	return seen.mock.calls[0][0]
}

afterEach(() => vi.unstubAllGlobals())

it('marks an album the catalog answered 404 for, with its artist', async () => {
	const detail = await openedWith('sp-404', () => Promise.resolve({ ok: false, status: 404 }))
	expect(detail).toMatchObject({ albumId: 'sp-404', unresolved: true, notInCatalog: { artistId: 'ar-1' } })
})

it('does not call an album missing when the lookup failed, and asks again next time', async () => {
	const failed = await openedWith('sp-503', () => Promise.resolve({ ok: false, status: 503 }))
	expect(failed.unresolved).toBe(true)
	expect(failed.notInCatalog).toBeUndefined()

	const retried = await openedWith('sp-503', () => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ album: { id: 'album-1' } }) }))
	expect(retried.albumId).toBe('album-1')
})
