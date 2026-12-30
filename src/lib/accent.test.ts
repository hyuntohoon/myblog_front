// The accent picker used to paint one hex in both themes, so blue text on the
// dark page had 2.06:1. The stored value stays that hex; the painted colour is a
// token with a light and a dark value.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { ACCENTS, accentValue } from './accent'

const css = readFileSync('src/styles/global.css', 'utf8')
const light = css.match(/:root \{\s*(--accent-[^}]*)\}/)?.[1] ?? ''
const dark = css.match(/:root\[data-theme='dark'\] \{\s*(--accent-[^}]*)\}/)?.[1] ?? ''
const token = (block: string, name: string) => block.match(new RegExp(`--accent-${name}:\\s*(#[0-9a-f]{6})`))?.[1] ?? ''

function luminance(hex: string): number {
	const [r, g, b] = [1, 3, 5].map((i) => {
		const v = Number.parseInt(hex.slice(i, i + 2), 16) / 255
		return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
	})
	return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
function contrast(a: string, b: string): number {
	const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
	return (hi + 0.05) / (lo + 0.05)
}

describe('accent choices', () => {
	it('the contrast function is right (control)', () => {
		expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 1)
		expect(contrast('#777777', '#ffffff')).toBeCloseTo(4.48, 1)
	})

	it.each(ACCENTS.map(({ key: name }) => name))('%s reads as text on the page in both themes', (name) => {
		expect(contrast(token(light, name), '#f5f3ee')).toBeGreaterThanOrEqual(4.5)
		expect(contrast(token(dark, name), '#141312')).toBeGreaterThanOrEqual(4.5)
	})

	it('a choice stored before the change resolves to its theme token', () => {
		// The four values older visits wrote to localStorage — do not edit.
		expect(accentValue('#c8332b')).toBe('var(--accent-red)')
		expect(accentValue('#1f3fa8')).toBe('var(--accent-blue)')
		expect(accentValue('#1f7a4a')).toBe('var(--accent-green)')
		expect(accentValue('#8a5cf0')).toBe('var(--accent-purple)')
		expect(accentValue('#123456')).toBe('#123456')
	})
})
