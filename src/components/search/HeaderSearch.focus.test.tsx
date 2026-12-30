// The header dropdown stayed open after Tab had left it, over the page being
// read, and Escape kept the highlighted row armed for the next Enter.
import type { UseMusicSearch } from '@lib/useMusicSearch'
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import HeaderSearch from './HeaderSearch'

vi.mock('@lib/reviewIndex', () => ({ loadReviews: () => Promise.resolve([]), filterReviews: () => [] }))
// one object for every render, as the real hook's memoised lists are
const state = vi.hoisted(() => ({
	query: 'miles',
	setQuery: vi.fn(),
	albums: [],
	artists: [{ id: 'ar-1', name: 'Miles Davis', cover_url: null, genres: [] }],
	tracks: [],
	hasMore: { album: 0, artist: 0, track: 0 },
	runDbSearch: () => Promise.resolve(),
	reset: vi.fn(),
}))
vi.mock('@lib/useMusicSearch', async importOriginal => ({
	...await importOriginal<typeof import('@lib/useMusicSearch')>(),
	useMusicSearch: () => state as unknown as UseMusicSearch,
}))

const field = () => screen.getByLabelText('검색')
const isOpen = () => screen.queryByText('Miles Davis') !== null

beforeEach(() => {
	Element.prototype.scrollIntoView = vi.fn()
	window.history.replaceState(null, '', '/')
	render(
<>
<HeaderSearch />
<a href="/x">outside</a>
</>,
)
	fireEvent.focus(field())
	fireEvent.change(field(), { target: { value: 'miles' } })
	expect(isOpen()).toBe(true)
})

describe('header search dropdown focus', () => {
	it('closes when focus moves outside', () => {
		fireEvent.blur(field(), { relatedTarget: screen.getByText('outside') })
		expect(isOpen()).toBe(false)
	})

	it('stays open for a pointer press on a result and for focus inside it', () => {
		fireEvent.blur(field(), { relatedTarget: null })
		expect(isOpen()).toBe(true)
		fireEvent.blur(field(), { relatedTarget: document.querySelector('[data-gsidx="0"]') })
		expect(isOpen()).toBe(true)
	})

	it('forgets the highlighted row on Escape', () => {
		fireEvent.keyDown(field(), { key: 'ArrowDown' })
		expect(document.querySelector('[data-gsidx="0"]')).toHaveClass('is-active')
		fireEvent.keyDown(field(), { key: 'Escape' })
		expect(isOpen()).toBe(false)
		fireEvent.focus(field())
		expect(isOpen()).toBe(true)
		expect(document.querySelector('[data-gsidx="0"]')).not.toHaveClass('is-active')
	})

	it('closes on Escape pressed inside the list', () => {
		fireEvent.keyDown(document.querySelector('[data-gsidx="0"]')!, { key: 'Escape' })
		expect(isOpen()).toBe(false)
	})
})
