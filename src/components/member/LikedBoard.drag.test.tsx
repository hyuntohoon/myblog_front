// ARCH-entity-interaction-v2 Step 5 — LikedBoard's TrackRow `drag` grant. The
// dragstart→bridge mechanism itself is already pinned by TrackRow.test.tsx; this
// test only pins the NEW glue — the row's dragstart carries a `kind: 'external',
// copies: true` payload (a liked track is not a bucket membership) built from the
// row's spotify_track_id + DB album id.
import type { SavedTracks } from './analysis.api'
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { PB_BOARD_DND_START_EVENT, PB_DND_START_EVENT } from '@lib/pocketBuckit/events'
import { addBucketItem } from '@lib/buckets'
import { bucketStore } from '@lib/pocketBuckit/bucketStore'
import { LikedBoard } from './LikedBoard'

const FIXTURE: SavedTracks = {
	items: [{
		spotify_track_id: 'sp-track-1',
		track_name: 'Helmet',
		artist_name: 'Steve Lacy',
		artist_id: null,
		album_name: 'Gemini Rights',
		album_id: 'album-db-1',
		album_sid: null,
		album: null,
		duration_ms: 202000,
		added_at: '2026-08-04T00:00:00Z',
	}],
	total: 1,
	lastSyncedAt: null,
}

vi.mock('./analysis.api', async importOriginal => ({
	...(await importOriginal<typeof import('./analysis.api')>()),
	listSavedTracks: () => Promise.resolve(FIXTURE),
}))

vi.mock('@lib/buckets', async importOriginal => ({
	...(await importOriginal<typeof import('@lib/buckets')>()),
	addBucketItem: vi.fn(),
}))

describe('likedBoard — drag grant', () => {
	it('dispatches an external, copies:true track payload on row dragstart', async () => {
		const startSpy = vi.fn()
		const boardStartSpy = vi.fn()
		window.addEventListener(PB_DND_START_EVENT, startSpy)
		window.addEventListener(PB_BOARD_DND_START_EVENT, boardStartSpy)

		render(<LikedBoard />)
		const row = (await screen.findByText('Helmet')).closest('[draggable]')!
		fireEvent.dragStart(row, { dataTransfer: {} })

		const expected = {
			ref: { entity: 'track', trackId: 'sp-track-1', albumId: 'album-db-1' },
			origin: { kind: 'external', copies: true },
		}
		expect((startSpy.mock.calls[0][0] as CustomEvent).detail).toEqual(expected)
		expect((boardStartSpy.mock.calls[0][0] as CustomEvent).detail).toEqual(expected)

		window.removeEventListener(PB_DND_START_EVENT, startSpy)
		window.removeEventListener(PB_BOARD_DND_START_EVENT, boardStartSpy)
	})
})

describe('likedBoard — 버킷에 담기', () => {
	it('refreshes the shared bucket tree, so the board and tray show the album', async () => {
		vi.mocked(addBucketItem).mockResolvedValue({ item: null, conflict: false })
		const ensureFresh = vi.spyOn(bucketStore, 'ensureFresh').mockResolvedValue()
		bucketStore.setTree([{ id: 'b1', name: '일반함', color: null, isDone: false, kind: 'review', type: 'general', isPublic: false, researchMode: 'off', albums: [], children: [] }])
		render(<LikedBoard />)
		await screen.findByText('Helmet')
		fireEvent.click(screen.getByRole('button', { name: '동작' }))
		fireEvent.click(screen.getByRole('button', { name: /버킷에 담기/ }))
		fireEvent.click(await screen.findByRole('button', { name: /일반함/ }))

		expect(await screen.findByText('‘Gemini Rights’ 담았어요.')).toBeInTheDocument()
		expect(ensureFresh).toHaveBeenCalledWith(true)
	})
})
