// The outliner used to scroll inside its own bordered box; it now flows with the
// page. The columns and the diagram keep their frame.
import { readFileSync } from 'node:fs'
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import GenreMap from './GenreMap'

const node = (id: string) => ({ id, slug: id, label: id, parentId: null, definitionMd: '', position: 0, albumCount: 1, children: [] })
vi.mock('@lib/genres', async importOriginal => ({
	...await importOriginal<typeof import('@lib/genres')>(),
	fetchGenreMap: () => Promise.resolve({ genres: [node('rock'), node('electronic')], edges: [] }),
}))

const css = readFileSync('src/styles/genres.css', 'utf8')
const style = document.createElement('style')
style.textContent = css

// The frame and the inner scroller both showed as overflow. jsdom keeps the
// shorthand and the longhand apart, and cannot compute the clamp() height.
function clips(el: Element): boolean {
	const { overflow, overflowY } = getComputedStyle(el)
	return overflow === 'hidden' || overflowY !== 'visible'
}

beforeEach(() => {
	localStorage.clear()
	document.head.append(style)
	vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
	window.history.replaceState(null, '', '/genres/')
})
afterEach(() => {
	style.remove()
	vi.unstubAllGlobals()
})

it('gives the outliner no box and no scroller of its own', async () => {
	render(<GenreMap />)
	const row = (await screen.findByText('rock')).closest('.gm-a-row')!
	for (let el = row.parentElement!; !el.matches('.gm-app-embed'); el = el.parentElement!) {
		expect([el.className, clips(el)]).toEqual([el.className, false])
	}
})

it('keeps the frame of the columns', async () => {
	render(<GenreMap />)
	fireEvent.click(await screen.findByRole('tab', { name: '칼럼' }))
	expect(clips(document.querySelector('.gm-stage-host')!)).toBe(true)
})

// jsdom applies no media queries, so this reads the phone rules themselves.
it('wraps a genre name between words only on a phone', () => {
	const phone = css.slice(css.indexOf('@media (max-width: 767px)'))
	expect(phone.match(/\.gm-a-label \{[^}]*\}/)?.[0]).toContain('overflow-wrap: break-word')
	expect(phone.match(/\.gm-a-labelwrap \{[^}]*\}/)?.[0]).toContain('flex-wrap: wrap')
})
