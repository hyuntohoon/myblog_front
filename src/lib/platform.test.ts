import { describe, expect, it } from 'vitest'
import { isApplePlatform } from './platform'

describe('isApplePlatform', () => {
	it.each([['MacIntel', true], ['iPad', true], ['Win32', false], ['Linux x86_64', false]])('%s → %s', (platform, want) => {
		expect(isApplePlatform({ platform, userAgent: '' })).toBe(want)
	})

	it('falls back to the user agent when platform is empty', () => {
		expect(isApplePlatform({ platform: '', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' })).toBe(true)
		expect(isApplePlatform({ platform: '', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' })).toBe(false)
	})
})
