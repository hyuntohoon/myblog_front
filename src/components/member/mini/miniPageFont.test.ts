import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { SANS_VAR } from '../../../design/fonts'

// /mini/ skips the site layout, so it has to load the UI font itself.
describe('mini page fonts', () => {
	const read = (path: string) => readFileSync(path, 'utf8')

	it('loads the font that --font-sans points at', () => {
		expect(read('src/design/fonts.css')).toContain(`var(${SANS_VAR})`)
		expect(read('src/pages/mini.astro')).toContain('<WebFonts sansOnly />')
		expect(read('src/design/WebFonts.astro')).toContain('<Font cssVariable={SANS_VAR}')
	})

	it('takes none of the shared web-font links', () => {
		expect(read('src/design/WebFonts.astro')).toMatch(/!sansOnly && \(\s*<Fragment>(\s*<link [^\n]*\/>){3}\s*<\/Fragment>/)
		expect(read('src/styles/miniPlayer.css')).toContain('@import \'../design/fonts.mini.css\';')
		expect(read('src/design/fonts.mini.css')).not.toMatch(/url\(|--font-serif:[^;]*Newsreader/)
	})

	it('draws the lyric lines in the UI font, like the web viewer', () => {
		expect(read('src/styles/miniPlayer.css')).toContain('font-family: var(--lyric-face,) var(--font-sans);')
	})
})
