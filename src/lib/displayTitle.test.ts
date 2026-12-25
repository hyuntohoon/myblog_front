import { describe, expect, it } from 'vitest'
import { creditsGuests, withoutReleaseSuffix } from './displayTitle'

describe('creditsGuests', () => {
	it.each(['KC2 (Feat. JMIN, 김하온 (HAON))', 'PIL (feat.키드밀리)', 'Song [ft. X]', 'Song (Featuring X)', 'Song feat. X'])('%s → credited', (t) => {
		expect(creditsGuests(t)).toBe(true)
	})

	it.each(['Left Feet', 'Left Feet (Remix)', 'Soft. Landing', 'Live in Ft. Worth', 'A Feat of Strength', 'Defeat. Again', 'K-FLIP'])('%s → not credited', (t) => {
		expect(creditsGuests(t)).toBe(false)
	})
})

describe('withoutReleaseSuffix', () => {
	it('drops the suffix only when the tag says the same', () => {
		expect(withoutReleaseSuffix('DOOM DACA - EP', 'ep')).toBe('DOOM DACA')
		expect(withoutReleaseSuffix('+ Fuerte - Single', 'single')).toBe('+ Fuerte')
		expect(withoutReleaseSuffix('DOOM DACA - EP', 'single')).toBe('DOOM DACA - EP')
		expect(withoutReleaseSuffix('Hits - Single', 'album')).toBe('Hits - Single')
		expect(withoutReleaseSuffix('Hits - Single', null)).toBe('Hits - Single')
	})

	it('leaves other titles alone', () => {
		expect(withoutReleaseSuffix('Every Single', 'single')).toBe('Every Single')
		expect(withoutReleaseSuffix('A - Single Life', 'single')).toBe('A - Single Life')
		expect(withoutReleaseSuffix(' - Single', 'single')).toBe(' - Single')
	})
})
