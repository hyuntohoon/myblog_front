// @vitest-environment node
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { themeColor } from './colors'

const css = readFileSync('src/design/tokens.css', 'utf8')
const backgrounds = [...css.matchAll(/--color-bg:\s*(#[0-9a-f]{6});/gi)].map(m => m[1])

describe('design colours', () => {
	it('themeColor repeats --color-bg, light then dark', () => {
		expect(backgrounds).toEqual([themeColor.light, themeColor.dark])
	})
})
