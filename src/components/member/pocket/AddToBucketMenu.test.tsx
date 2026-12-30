import type { BoardAlbum } from '@lib/buckets'
import type { AddTarget } from './AddToBucketMenu'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useRef, useState } from 'react'
import * as buckets from '@lib/buckets'
import { useDismissable } from '@lib/useDismissable'
import { CatalogAlbumCardAdapter } from '@components/shared/CatalogAlbumCardAdapter'
import { AddToBucketMenu } from './AddToBucketMenu'

vi.mock('@lib/auth', () => ({
	isLoggedIn: () => true,
	goLogin: vi.fn(),
}))

vi.mock('@lib/buckets', () => ({
	addBucketItem: vi.fn(),
	addBucketPlayback: vi.fn(),
	addBucketReview: vi.fn(),
	addBucketSnapshot: vi.fn(),
	addBucketTrack: vi.fn(),
	deleteBucketItem: vi.fn(),
	expandAlbumTracks: vi.fn(),
	isManualAddTarget: () => true,
	listBuckets: vi.fn().mockResolvedValue([]),
	PLAYBACK_TYPE: 'playback',
}))

vi.mock('@lib/pocketBuckit/bucketStore', () => ({
	bucketStore: { ensureFresh: vi.fn().mockResolvedValue(undefined) },
}))

vi.mock('@lib/playback/session', () => ({
	playbackSession: { onDropped: vi.fn() },
}))

vi.mock('@lib/postLoginIntent', () => ({
	writePostLoginIntent: vi.fn(),
}))

const originalOffsetParent = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetParent')

beforeEach(() => {
	Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
		configurable: true,
		get() {
			return this.parentElement
		},
	})
})

afterEach(() => {
	if (originalOffsetParent)
		Object.defineProperty(HTMLElement.prototype, 'offsetParent', originalOffsetParent)
})

function NestedHarness({ onHostClose }: { onHostClose: () => void }) {
	const hostRef = useRef<HTMLDivElement>(null)
	useDismissable(true, onHostClose, hostRef, { autoFocus: false })
	return (
		<div ref={hostRef} role="dialog" aria-label="앨범 메모">
			<AddToBucketMenu item={{ itemType: 'track', trackId: 'track-1', title: 'So What' }} />
		</div>
	)
}

describe('addToBucketMenu dismissable stack', () => {
	beforeEach(() => {
		document.body.style.overflow = ''
	})
	afterEach(() => {
		document.body.style.overflow = ''
	})

	it('traps focus in the picker and lets Escape close it before its host', async () => {
		const onHostClose = vi.fn()
		render(<NestedHarness onHostClose={onHostClose} />)

		fireEvent.click(screen.getByRole('button', { name: '버킷에 담기' }))
		const picker = await screen.findByRole('dialog', { name: '버킷 선택' })
		const controls = [...picker.querySelectorAll<HTMLButtonElement>('button')]
		const close = screen.getByRole('button', { name: '닫기' })
		// The picker's autofocus runs in an effect, which `findByRole` above does not
		// wait for — the dialog is in the DOM a tick before focus moves into it. The
		// bare assertion was a race that only lost under load (it began failing in CI
		// when this suite grew); waiting for the focus to land drops the timing
		// assumption without weakening what is asserted.
		await waitFor(() => expect(document.activeElement).toBe(close))

		controls.at(-1)!.focus()
		fireEvent.keyDown(controls.at(-1)!, { key: 'Tab' })
		expect(document.activeElement).toBe(close)

		fireEvent.keyDown(document, { key: 'Escape' })
		await waitFor(() => expect(screen.queryByRole('dialog', { name: '버킷 선택' })).not.toBeInTheDocument())
		expect(onHostClose).not.toHaveBeenCalled()

		fireEvent.keyDown(document, { key: 'Escape' })
		expect(onHostClose).toHaveBeenCalledTimes(1)
	})

	it('locks background scroll while the nested picker is open and releases it on close', async () => {
		const onHostClose = vi.fn()
		render(<NestedHarness onHostClose={onHostClose} />)
		expect(document.body.style.overflow).toBe('')

		fireEvent.click(screen.getByRole('button', { name: '버킷에 담기' }))
		await screen.findByRole('dialog', { name: '버킷 선택' })
		// `waitFor`, not a bare assert. `useScrollLock` applies the lock in a
		// PASSIVE EFFECT, and `findByRole` resolves as soon as the node exists —
		// so "the dialog is in the DOM" and "its effect has run" are two different
		// instants, and asserting the second at the first is timing-dependent by
		// construction. It happened to pass until this file grew; it then failed a
		// deploy on `main` with `expected '' to be 'hidden'`.
		//
		// Same defect and same fix as the focus assertion two steps up in this file
		// (ARCH Step 2). Structural, not a retry: the mutation check below proves it
		// still fails when the lock is actually gone.
		await waitFor(() => expect(document.body.style.overflow).toBe('hidden'))

		fireEvent.keyDown(document, { key: 'Escape' })
		await waitFor(() => expect(screen.queryByRole('dialog', { name: '버킷 선택' })).not.toBeInTheDocument())
		await waitFor(() => expect(document.body.style.overflow).toBe(''))
	})
})

describe('home album-card add fallback', () => {
	it('opens the existing picker and writes the catalog album id', async () => {
		vi.mocked(buckets.listBuckets).mockResolvedValue([{
			id: 'bucket-1',
			name: 'Pocket Buckit',
			color: null,
			isDone: false,
			kind: 'review',
			type: 'general',
			isPublic: false,
			researchMode: 'off',
			albums: [],
			children: [],
		}])
		vi.mocked(buckets.addBucketItem).mockResolvedValue({ item: null, conflict: true })

		render(
			<CatalogAlbumCardAdapter
				data={{
					catalogAlbumId: 'album-1',
					spotifyAlbumId: null,
					title: 'Kind of Blue',
					artist: 'Miles Davis',
					artistId: 'artist-1',
					cover: null,
					year: 1959,
				}}
				layout="grid"
			/>,
		)

		fireEvent.click(screen.getByRole('button', { name: 'Kind of Blue 버킷에 담기' }))
		const picker = await screen.findByRole('dialog', { name: '버킷 선택' })
		expect(picker).toHaveTextContent('«Kind of Blue» 담기')
		fireEvent.click(screen.getByRole('button', { name: 'Pocket Buckit' }))

		await waitFor(() => expect(buckets.addBucketItem).toHaveBeenCalledWith('bucket-1', 'album-1'))
	})
})

// FEAT-playback-bucket-player Step 8 — the mobile/non-drag peer of boardDnd.ts's
// routeAlbumDrop PLAYBACK_TYPE branch: an album dropped on the Playback Bucket
// expands into its tracks, the same as the drag path, rather than 400ing on a
// plain album add (the backend's add_item type gate rejects item_type='album'
// on a type='playback' bucket).
describe('album add fallback into the Playback Bucket', () => {
	const playbackBucket = {
		id: 'pb-1',
		name: '대기열',
		color: null,
		isDone: false,
		kind: 'playback_queue',
		type: 'playback',
		isPublic: false,
		researchMode: 'off',
		albums: [],
		children: [],
	}

	it('expands the album into its tracks instead of a plain album add', async () => {
		vi.mocked(buckets.addBucketItem).mockClear()
		vi.mocked(buckets.listBuckets).mockResolvedValue([playbackBucket])
		vi.mocked(buckets.expandAlbumTracks).mockResolvedValue([
			{ id: 't1', title: 'So What', artistNames: ['Miles Davis'] },
			{ id: 't2', title: 'Freddie Freeloader', artistNames: ['Miles Davis'] },
		])

		render(<AddToBucketMenu item={{ albumId: 'album-1', title: 'Kind of Blue' }} />)

		fireEvent.click(screen.getByRole('button', { name: '버킷에 담기' }))
		await screen.findByRole('dialog', { name: '버킷 선택' })
		fireEvent.click(screen.getByRole('button', { name: '대기열' }))

		await waitFor(() => expect(buckets.expandAlbumTracks).toHaveBeenCalledWith('pb-1', 'album-1'))
		expect(buckets.addBucketItem).not.toHaveBeenCalled()
		await screen.findByText('2곡을 대기열에 담았어요')
	})

	it('reports a real no-tracks-synced-yet state rather than a generic failure', async () => {
		vi.mocked(buckets.listBuckets).mockResolvedValue([playbackBucket])
		vi.mocked(buckets.expandAlbumTracks).mockResolvedValue([])

		render(<AddToBucketMenu item={{ albumId: 'album-2', title: 'No Tracks Yet' }} />)

		fireEvent.click(screen.getByRole('button', { name: '버킷에 담기' }))
		await screen.findByRole('dialog', { name: '버킷 선택' })
		fireEvent.click(screen.getByRole('button', { name: '대기열' }))

		await screen.findByText('이 앨범은 아직 곡 정보가 없어요')
	})
})

describe('buckets the server would refuse', () => {
	const make = (name: string, type: string) => ({ id: name, name, color: null, isDone: false, kind: type === 'playback' ? 'playback_queue' : 'review', type, isPublic: false, researchMode: 'off', albums: [], children: [] })

	beforeEach(() => {
		vi.mocked(buckets.listBuckets).mockResolvedValue([make('일반함', 'general'), make('아티스트함', 'artist'), make('대기열함', 'playback')])
	})

	const shown = () => ['일반함', '아티스트함', '대기열함'].filter(name => screen.queryByRole('button', { name }) !== null)

	async function offered(item: AddTarget): Promise<string[]> {
		render(<AddToBucketMenu item={item} autoOpen render={() => null} />)
		await screen.findByRole('dialog', { name: '버킷 선택' })
		return shown()
	}

	it('offers an album the general and playback buckets', async () => {
		expect(await offered({ albumId: 'album-1', title: 'Kid A' })).toEqual(['일반함', '대기열함'])
	})

	it('offers a song the playback bucket only as a queue entry', async () => {
		expect(await offered({ itemType: 'track', trackId: 'track-1', title: 'Idioteque' })).toEqual(['일반함'])
		fireEvent.click(screen.getByRole('button', { name: '대기열로' }))
		expect(shown()).toEqual(['일반함', '대기열함'])
	})

	it('offers a review the general buckets only', async () => {
		expect(await offered({ itemType: 'review', reviewTargetId: 'post-1', title: '평론' })).toEqual(['일반함'])
	})
})

describe('result toast under a host that unmounts on onResolved', () => {
	function Host() {
		const [open, setOpen] = useState(true)
		return open ? <AddToBucketMenu item={{ itemType: 'track', trackId: 'track-1', title: 'Idioteque' }} autoOpen render={() => null} onResolved={() => setOpen(false)} /> : <p>끝</p>
	}

	it('stays up with its 되돌리기, then lets the host go', async () => {
		vi.mocked(buckets.listBuckets).mockResolvedValue([{ id: 'b1', name: '일반함', color: null, isDone: false, kind: 'review', type: 'general', isPublic: false, researchMode: 'off', albums: [], children: [] }])
		vi.mocked(buckets.addBucketTrack).mockResolvedValue({ item: { itemId: 'item-1' } as BoardAlbum, conflict: false })
		vi.mocked(buckets.deleteBucketItem).mockResolvedValue()
		render(<Host />)
		fireEvent.click(await screen.findByRole('button', { name: '일반함' }))

		expect(await screen.findByText('Idioteque 담았어요')).toBeInTheDocument()
		fireEvent.click(screen.getByRole('button', { name: '되돌리기' }))
		expect(buckets.deleteBucketItem).toHaveBeenCalledWith('b1', 'item-1')
		expect(await screen.findByText('끝')).toBeInTheDocument()
	})
})
