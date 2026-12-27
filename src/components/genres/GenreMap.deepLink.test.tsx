// /genres/?g=slug opened a row far below the fold and left the page at the top.
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { buildDoc } from './gm-model'
import GenreMap from './GenreMap'
import TreeA from './TreeA'

const node = (id: string, parentId: string | null = null, children: unknown[] = []) => ({ id, slug: id, label: id, parentId, definitionMd: '', position: 0, albumCount: 1, children })
vi.mock('@lib/genres', async importOriginal => ({
	...await importOriginal<typeof import('@lib/genres')>(),
	fetchGenreMap: () => Promise.resolve({ genres: [node('rock'), node('blues', null, [node('rnb', 'blues', [node('doo-wop', 'rnb')])]), node('world-other')], edges: [] }),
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

it('opens the parents of a linked sub-genre and brings its row into view', async () => {
	top = 1100
	window.history.replaceState(null, '', '/genres/?g=doo-wop')
	render(<GenreMap />)
	await waitFor(() => expect(scrolled).toHaveBeenCalledWith('doo-wop'))
	expect(document.querySelector('[data-gm-row="blues"]')).toHaveAttribute('aria-expanded', 'true')
})

// P7 — closing a row also selects it, and the selection reopened it.
it('closes an open row on the first click', async () => {
	window.history.replaceState(null, '', '/genres/')
	render(<GenreMap />)
	fireEvent.click(await screen.findByRole('button', { name: '모두 펼치기' }))
	const row = document.querySelector('[data-gm-row="blues"]')!
	expect(row).toHaveAttribute('aria-expanded', 'true')

	fireEvent.click(row)
	expect(row).toHaveAttribute('aria-expanded', 'false')
	fireEvent.click(row)
	expect(row).toHaveAttribute('aria-expanded', 'true')
})

it('opens the parents of a genre selected from outside the outline, also after a row was closed by hand', () => {
	const doc = buildDoc([node('rock'), node('blues', null, [node('rnb', 'blues', [node('doo-wop', 'rnb')])])] as never, [])
	const onSelect = vi.fn()
	const tree = (selId: string | null) => <TreeA doc={doc} selId={selId} onSelect={onSelect} onNavigate={vi.fn()} />
	const row = (id: string) => document.querySelector(`[data-gm-row="${id}"]`)
	const view = render(tree('blues'))

	fireEvent.click(row('blues')!)
	expect(row('blues')).toHaveAttribute('aria-expanded', 'false')

	view.rerender(tree('doo-wop'))
	expect(row('blues')).toHaveAttribute('aria-expanded', 'true')
	expect(row('doo-wop')).toHaveAttribute('aria-expanded', 'true')

	fireEvent.click(screen.getByRole('button', { name: '모두 펼치기' }))
	fireEvent.click(screen.getByRole('button', { name: '모두 접기' }))
	view.rerender(tree('blues'))
	expect(row('blues')).toHaveAttribute('aria-expanded', 'true')
})
