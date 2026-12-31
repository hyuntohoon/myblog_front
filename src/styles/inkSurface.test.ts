import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// --color-text turns cream in dark mode, so white on it cannot be read.
describe('text on a --color-text surface', () => {
	it('never hard-codes white', () => {
		const ink = /background(?:-color)?\s*:\s*var\(--color-text\)/
		const white = /(?<![-\w])color\s*:\s*(?:#fff(?:fff)?|white)\b/i
		const offenders = readdirSync('src/styles', { recursive: true, encoding: 'utf8' })
			.filter(file => file.endsWith('.css'))
			.flatMap(file => (readFileSync(`src/styles/${file}`, 'utf8').match(/\{[^{}]*\}/g) ?? [])
				.filter(body => ink.test(body) && white.test(body))
				.map(body => `${file} ${body}`))

		expect(offenders).toEqual([])
	})
})
