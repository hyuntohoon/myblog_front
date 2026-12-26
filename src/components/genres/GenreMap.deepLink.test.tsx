// /genres/?g=slug opened a row far below the fold and left the page at the top.
import { render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import GenreMap from './GenreMap'

const node = (id: string) => ({ id, slug: id, label: id, parentId: null, definitionMd: '', position: 0, albumCount: 1, children: [] })
vi.mock('@lib/genres', async importOriginal => ({
	...await importOriginal<typeof import('@lib/genres')>(),
	fetchGenreMap: () => Promise.resolve({ genres: [node('rock'), node('world-other')], edges: [] }),
	fetchGenreTree: () => Promise.resolve([node('rock'), node('world-other')]),
}))

const scrolled = vi.fn()
let top = 0
beforeEach(() => {
	scrolled.mockReset()
	localStorage.clear()
	Element.prototype.scrollIntoView = function () {
		scrolled((this as HTMLElement).dataset.gmRow)
	}
	vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => ({ top }) as DOMRect)
	vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
	window.history.replaceState(null, '', '/genres/?g=world-other')
})
afterEach(() => {
	vi.restoreAllMocks()
	vi.unstubAllGlobals()
})

it('brings a linked genre below the fold into view', async () => {
	top = 1100
	render(<GenreMap />)
	await waitFor(() => expect(scrolled).toHaveBeenCalledWith('world-other'))
})

it('does not move the page when the row is already near the top', async () => {
	top = 200
	render(<GenreMap />)
	await waitFor(() => expect(document.querySelector('[data-gm-row="world-other"]')).toHaveAttribute('aria-expanded', 'true'))
	expect(scrolled).not.toHaveBeenCalled()
	expect(screen.getAllByRole('button').length).toBeGreaterThan(0)
})
