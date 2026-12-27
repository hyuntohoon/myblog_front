import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const links = () => [...document.head.querySelectorAll<HTMLLinkElement>('link[data-lyric-font]')].map(l => l.dataset.lyricFont)

async function load() {
	const font = await import('./lyricFont')
	const { LyricFontPicker } = await import('./LyricFontPicker')
	function Lines({ surface }: { surface: 'viewer' | 'sheet' | 'mini' }) {
		return <p data-testid={surface}>{font.useLyricFont(surface).face}</p>
	}
	return { ...font, LyricFontPicker, Lines }
}

beforeEach(() => {
	vi.resetModules()
	localStorage.clear()
	document.head.innerHTML = ''
	document.documentElement.style.setProperty('--font-plex-sans', '"Plex-abc", "Plex-abc fallback", sans-serif')
})
afterEach(cleanup)

describe('lyricFace', () => {
	it('adds nothing when nothing is chosen', async () => {
		const { lyricFace } = await load()
		for (const s of ['viewer', 'sheet', 'mini'] as const) expect(lyricFace({ en: '', ko: '' }, s)).toBe('')
	})

	it('puts the English font before the Korean one', async () => {
		const { lyricFace } = await load()
		expect(lyricFace({ en: 'Inter', ko: 'Gowun Batang' }, 'viewer')).toBe('"Inter","Gowun Batang",')
		expect(lyricFace({ en: 'Inter', ko: '' }, 'sheet')).toBe('"Inter",')
	})

	it('keeps the surface\'s own Latin when only the Korean font is chosen', async () => {
		const { lyricFace } = await load()
		expect(lyricFace({ en: '', ko: 'Noto Sans KR' }, 'viewer')).toBe('"Plex-abc","Noto Sans KR",')
		expect(lyricFace({ en: '', ko: 'Noto Sans KR' }, 'sheet')).toBe('"Newsreader","Noto Sans KR",')
		expect(lyricFace({ en: '', ko: 'Noto Sans KR' }, 'mini')).toBe('"Lyric Mini Latin","Noto Sans KR",')
	})
})

describe('the choice', () => {
	it('loads no font while both are 기본', async () => {
		const { Lines } = await load()
		render(<Lines surface="viewer" />)
		expect(links()).toEqual([])
	})

	it('reaches every open surface, is stored, and goes back to 기본', async () => {
		const { Lines, LyricFontPicker } = await load()
		render(
<>
<Lines surface="viewer" />
<Lines surface="sheet" />
<LyricFontPicker />
</>,
)
		fireEvent.click(screen.getByRole('button', { name: /^Inter/ }))
		fireEvent.click(screen.getByRole('button', { name: /^고운바탕/ }))
		expect(screen.getByTestId('viewer').textContent).toBe('"Inter","Gowun Batang",')
		expect(screen.getByTestId('sheet').textContent).toBe('"Inter","Gowun Batang",')
		expect(localStorage.getItem('lyric:font-en')).toBe('Inter')
		expect(localStorage.getItem('lyric:font-ko')).toBe('Gowun Batang')
		fireEvent.click(screen.getByRole('button', { name: '둘 다 기본으로' }))
		expect(screen.getByTestId('viewer').textContent).toBe('')
		expect(localStorage.getItem('lyric:font-en')).toBeNull()
	})

	it('loads only the stored fonts, and puts them back after a page change', async () => {
		localStorage.setItem('lyric:font-ko', 'Nanum Pen Script')
		const { Lines } = await load()
		render(<Lines surface="viewer" />)
		expect(links()).toEqual(['Nanum Pen Script'])
		document.head.innerHTML = ''
		act(() => void document.dispatchEvent(new Event('astro:after-swap')))
		expect(links()).toEqual(['Nanum Pen Script'])
	})

	it('reads an unknown stored name as 기본', async () => {
		localStorage.setItem('lyric:font-en', 'x"; color: red')
		const { Lines } = await load()
		render(<Lines surface="viewer" />)
		expect(screen.getByTestId('viewer').textContent).toBe('')
	})

	it('follows a change made in another tab', async () => {
		const { Lines } = await load()
		render(<Lines surface="sheet" />)
		localStorage.setItem('lyric:font-en', 'Caveat')
		act(() => void window.dispatchEvent(new StorageEvent('storage', { key: 'lyric:font-en' })))
		expect(screen.getByTestId('sheet').textContent).toBe('"Caveat",')
	})
})
