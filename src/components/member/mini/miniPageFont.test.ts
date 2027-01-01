import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// /mini/ skips the site layout, so it has to load the UI font itself.
describe('mini page fonts', () => {
	const read = (path: string) => readFileSync(path, 'utf8')

	it('loads the font that --font-sans points at', () => {
		expect(read('src/styles/global.css')).toContain('var(--font-plex-sans)')
		expect(read('src/pages/mini.astro')).toContain('<Font cssVariable="--font-plex-sans"')
	})

	it('draws the lyric lines in the UI font, like the web viewer', () => {
		expect(read('src/styles/miniPlayer.css')).toContain('font-family: var(--lyric-face,) var(--font-sans);')
	})
})
