import type { DockState } from '@lib/dockTear'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AlbumDetail } from './AlbumDetail'

const FIXTURE = {
	album: { id: 'album-1', title: 'Kind of Blue', release_date: '1959-08-17', cover_url: null, album_type: 'album', label: null },
	artists: [],
	tracks: [{ id: 't1', title: 'So What', track_no: 1, duration_sec: 545, spotify_id: 'sp-1', feat_artist_names: [] }],
}

let mobileMatches = false

vi.mock('@lib/albumDetail', () => ({
	getCachedAlbumDetail: () => FIXTURE,
	fetchAlbumDetail: () => new Promise(() => {}),
}))

vi.mock('@lib/buckets', () => ({
	updateBucketItemMemo: vi.fn(() => Promise.resolve({})),
}))

vi.mock('../album/reviews.api', () => ({
	fetchMyAlbumStates: vi.fn(() => new Promise(() => {})),
	putMyAlbumState: vi.fn(() => Promise.resolve({ rating: null, comment: '' })),
	RATING_COMMENT_MAX: 280,
	RatingRateLimitError: class RatingRateLimitError extends Error {},
}))

vi.mock('./panel/ContextPanel', () => ({
	ContextPanel: ({ dock, patch }: { dock: DockState, patch: (value: Partial<DockState>) => void }) => (
		<button type="button" onClick={() => patch({ docked: !dock.docked, dragging: false, freePos: null })}>
			{dock.docked ? '테스트 분리' : '테스트 도킹'}
		</button>
	),
}))

function setViewport(width: number, height: number) {
	Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
	Object.defineProperty(window, 'innerHeight', { configurable: true, value: height })
}

function renderMemo(isOwner = true) {
	return render(
		<AlbumDetail
			album={{ album: 'Kind of Blue', artist: 'Miles Davis', albumId: 'album-1', writable: true, bucketId: 'bucket-1', itemId: 'item-1' }}
			isOwner={isOwner}
			reviews={[]}
			onClose={() => {}}
		/>,
	)
}

beforeEach(() => {
	sessionStorage.clear()
	mobileMatches = false
	setViewport(1600, 1000)
	window.matchMedia = vi.fn().mockImplementation((query: string) => ({
		matches: query === '(max-width: 767px)' ? mobileMatches : false,
		media: query,
		onchange: null,
		addListener: vi.fn(),
		removeListener: vi.fn(),
		addEventListener: vi.fn(),
		removeEventListener: vi.fn(),
		dispatchEvent: vi.fn(),
	}))
})

describe('memoWindow surface geometry', () => {
	it('mounts with research docked inside the centred 1120px default footprint', () => {
		const { container } = renderMemo()
		const modal = container.querySelector('.memo-modal-lg') as HTMLElement
		expect(modal).toHaveClass('is-surface-mounted')
		expect(screen.getByRole('button', { name: '테스트 분리' })).toBeInTheDocument()
		// memo content ≈747 + dock ≈373 (½ of content) = the 1120 outer width, centred in 1600
		expect(modal.style.left).toBe('240px')
		expect(modal.style.top).toBe('70px')
		expect(Number.parseFloat(modal.style.width)).toBeCloseTo(1120, 5)
		expect(Number.parseFloat(modal.style.getPropertyValue('--lys-dock-w'))).toBeCloseTo(1120 / 3, 5)
		expect(modal.style.height).toBe('860px')
		expect(screen.getByRole('textbox', { name: '메모' })).toHaveFocus()
	})

	it('gives a member the memo alone: no research panel, no button to open one', async () => {
		const { container } = renderMemo(false)
		const modal = container.querySelector('.memo-modal-lg') as HTMLElement
		await waitFor(() => expect(modal).toHaveClass('is-surface-mounted'))
		expect(screen.getByRole('textbox', { name: '메모' })).toBeInTheDocument()
		expect(screen.queryByRole('button', { name: '테스트 분리' })).not.toBeInTheDocument()
		expect(screen.queryByRole('button', { name: '리서치 노트 열기' })).not.toBeInTheDocument()
		// Centred at its own width, with no empty column where the panel would be.
		expect(Number.parseFloat(modal.style.left) * 2 + Number.parseFloat(modal.style.width)).toBeCloseTo(1600, 5)
	})

	it.each([1280, 1440, 1600])('keeps the lyrics panel on screen when a member opens it at %i px', (viewport) => {
		setViewport(viewport, 900)
		const { container } = renderMemo(false)
		const modal = container.querySelector('.memo-modal-lg') as HTMLElement
		fireEvent.click(screen.getByTitle('가사 보기'))
		expect(screen.getByRole('button', { name: '테스트 분리' })).toBeInTheDocument()
		expect(Number.parseFloat(modal.style.left) + Number.parseFloat(modal.style.width)).toBeLessThanOrEqual(viewport)
	})

	it.each([1440, 1280])('keeps the lyrics panel on screen when the browser shrinks to %i px', (viewport) => {
		setViewport(1920, 900)
		const { container } = renderMemo(false)
		const modal = container.querySelector('.memo-modal-lg') as HTMLElement
		fireEvent.click(screen.getByTitle('가사 보기'))
		setViewport(viewport, 900)
		fireEvent(window, new Event('resize'))
		expect(Number.parseFloat(modal.style.left) + Number.parseFloat(modal.style.width)).toBeLessThanOrEqual(viewport)
	})

	it('gives the memo its own width back when the panel that narrowed it detaches', () => {
		setViewport(1280, 900)
		const { container } = renderMemo(false)
		const modal = container.querySelector('.memo-modal-lg') as HTMLElement
		const alone = Number.parseFloat(modal.style.width)
		fireEvent.click(screen.getByTitle('가사 보기'))
		expect(Number.parseFloat(modal.style.width) - Number.parseFloat(modal.style.getPropertyValue('--lys-dock-w'))).toBeLessThan(alone)
		fireEvent.click(screen.getByRole('button', { name: '테스트 분리' }))
		expect(Number.parseFloat(modal.style.width)).toBeCloseTo(alone, 5)
	})

	it('keeps the chosen width when only the height is dragged beside a panel', () => {
		setViewport(1280, 900)
		const { container } = renderMemo(false)
		const modal = container.querySelector('.memo-modal-lg') as HTMLElement
		const alone = Number.parseFloat(modal.style.width)
		fireEvent.click(screen.getByTitle('가사 보기'))
		const handle = container.querySelector('[data-resize-edge="s"]') as HTMLElement
		fireEvent.pointerDown(handle, { button: 0, pointerId: 4, clientX: 0, clientY: 0 })
		fireEvent.pointerMove(handle, { pointerId: 4, clientX: 0, clientY: -60 })
		fireEvent.pointerUp(handle, { pointerId: 4, clientX: 0, clientY: -60 })
		fireEvent.click(screen.getByRole('button', { name: '테스트 분리' }))
		expect(Number.parseFloat(modal.style.width)).toBeCloseTo(alone, 5)
	})

	it('pulls a stored position back inside the viewport when the dock widens the window', () => {
		sessionStorage.setItem('lf_memo_geo', JSON.stringify({ left: 700, top: 70, width: 880, height: 860 }))
		const { container } = renderMemo()
		const modal = container.querySelector('.memo-modal-lg') as HTMLElement
		expect(modal.style.width).toBe('1320px')
		expect(modal.style.left).toBe('272px')
	})

	it('moves from its header and clamps the modal to the viewport margin', () => {
		const { container } = renderMemo()
		const modal = container.querySelector('.memo-modal-lg') as HTMLElement
		const header = container.querySelector('.memo-lg-bar') as HTMLElement
		fireEvent.pointerDown(header, { button: 0, pointerId: 2, clientX: 300, clientY: 100 })
		fireEvent.pointerMove(header, { pointerId: 2, clientX: -500, clientY: -500 })
		expect(modal.style.left).toBe('8px')
		expect(modal.style.top).toBe('8px')
		fireEvent.pointerUp(header, { pointerId: 2, clientX: -500, clientY: -500 })
	})

	it('resizes within the injected desktop constraints', () => {
		const { container } = renderMemo()
		const modal = container.querySelector('.memo-modal-lg') as HTMLElement
		const handle = container.querySelector('[data-resize-edge="se"]') as HTMLElement
		fireEvent.pointerDown(handle, { button: 0, pointerId: 3, clientX: 0, clientY: 0 })
		fireEvent.pointerMove(handle, { pointerId: 3, clientX: 100, clientY: 50 })
		// content ≈747 → ≈847 while the docked column stays frozen at ≈373
		expect(Number.parseFloat(modal.style.width)).toBeCloseTo(1220, 5)
		expect(modal.style.height).toBe('910px')
		fireEvent.pointerUp(handle, { pointerId: 3, clientX: 100, clientY: 50 })
		const stored = JSON.parse(sessionStorage.getItem('lf_memo_geo')!)
		expect(stored.width).toBeCloseTo(2240 / 3 + 100, 5)
		expect(stored.height).toBe(910)
	})

	it('shrinks the outer modal by the reserved dock width when the panel detaches', () => {
		const { container } = renderMemo()
		const modal = container.querySelector('.memo-modal-lg') as HTMLElement
		const dockedWidth = Number.parseFloat(modal.style.width)
		expect(dockedWidth).toBeCloseTo(1120, 5)

		fireEvent.click(screen.getByRole('button', { name: '테스트 분리' }))
		const floatingWidth = Number.parseFloat(modal.style.width)
		expect(floatingWidth).toBeCloseTo(2240 / 3, 5)
		expect(dockedWidth - floatingWidth).toBeCloseTo(1120 / 3, 5)
	})

	it('keeps the original centred, handle-free modal path on mobile', async () => {
		mobileMatches = true
		setViewport(390, 844)
		const { container } = renderMemo()
		const modal = container.querySelector('.memo-modal-lg') as HTMLElement
		await waitFor(() => expect(modal).not.toHaveClass('is-surface-mounted'))
		expect(modal.style.left).toBe('')
		expect(modal.style.top).toBe('')
		expect(modal.style.width).toBe('')
		expect(modal.style.height).toBe('')
		expect(container.querySelector('[data-resize-edge]')).not.toBeInTheDocument()
		// the phone panel is a modal over the memo, so it waits for an explicit open
		expect(screen.queryByRole('button', { name: '테스트 분리' })).not.toBeInTheDocument()
		expect(screen.getByRole('button', { name: '리서치 노트 열기' })).toBeInTheDocument()
	})
})
