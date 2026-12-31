import type { components } from '../src/lib/api.gen'
import { ALBUM_ID, kindOfBlueDetail, meOwner } from './data'
import { expect, test } from './fixtures'

// The standalone lyrics sheet is at most 600px wide and its toolbar is about as
// wide as that in 한 줄씩 mode. Sharing a row, it squeezed the track identity to
// nothing; wrapped, it could push 닫기 alone onto a second row, depending on the
// font. So the identity and the toolbar each get a row and 닫기 is pinned to the
// top right — layout that jsdom cannot see.

const TRACK = 'A Rather Long Track Title That Cannot Fit On One Line Of The Sheet'

const lyrics = {
	availability: 'ok',
	normalizer_version: 1,
	trackable: true,
	source_kind: 'synced',
	segments: [{ i: 0, text: 'placeholder line', start_ms: 0, text_ko: '자리 표시 줄' }],
	translation: { status: 'done', lang: 'ko', origin: 'poller' },
	// One annotation brings in the 해설 표시 select, the widest toolbar control.
	annotations: [{ id: 1, ordinal: 1, start_i: 0, end_i: 0, status: 'unique', occurrences: 1, votes_total: 1, disputed: false, fragment: 'placeholder line', body_ko: '해설', translation_status: 'done' }],
} satisfies components['schemas']['Backend_LyricsResponse']

// The Spotify library crate is read-only, so its albums open the plain album
// modal, and that modal's 가사 opens the standalone sheet.
const buckets = {
	buckets: [{
		id: 'bkt-lib',
		name: '라이브러리',
		kind: 'spotify_library',
		items: [{ id: 'itm-1', album_id: ALBUM_ID, album: { title: 'Kind of Blue', artist_names: ['Miles Davis'], cover_url: null } }],
		children: [],
	}],
}

for (const width of [1280, 900, 390, 320]) {
	test(`lyrics sheet header keeps the track readable at ${width}px`, async ({ page, api }) => {
		await page.setViewportSize({ width, height: 800 })
		api.on('GET', '/api/me', { json: meOwner })
		api.on('GET', `/api/members/${meOwner.handle}`, { json: { handle: meOwner.handle, display_name: 'e2e', created_at: meOwner.created_at, review_count: 0, reviews: [] } })
		api.on('GET', '/api/buckets', { json: buckets })
		api.on('GET', `/api/music/albums/${ALBUM_ID}`, { json: { ...kindOfBlueDetail, tracks: [{ ...kindOfBlueDetail.tracks[0], title: TRACK, spotify_id: 'sp1' }] } })
		api.on('GET', '/api/lyrics/sp1', { json: lyrics })

		await page.goto(`/members/?u=${meOwner.handle}&tab=bucket`)
		await page.getByRole('button', { name: '라이브러리 버킷 열기' }).click()
		await page.getByRole('button', { name: /Kind of Blue/ }).first().click()
		await page.getByRole('dialog', { name: '앨범 상세' }).getByRole('button', { name: /가사/ }).first().click()

		const sheet = page.getByRole('dialog', { name: '가사' })
		await expect(sheet.getByRole('button', { name: '글꼴' })).toBeVisible()

		for (const mode of ['한 줄씩', '나란히']) {
			await sheet.getByRole('button', { name: mode }).click()
			// Soft, so a failure reports every mode and measurement at once.
			const box = async (selector: string) => (await sheet.locator(selector).boundingBox())!
			const head = await box('.lys-head')
			const title = await box('.lys-title')
			expect.soft(title.width, `${mode}: title width`).toBeGreaterThanOrEqual(150)
			expect.soft((await box('.lys-sub')).width, `${mode}: artist line width`).toBeGreaterThanOrEqual(150)
			expect.soft((await box('.lys-eyebrow')).height, `${mode}: eyebrow stays on one line`).toBeLessThan(24)
			expect.soft(head.height, `${mode}: header height`).toBeLessThan(220)
			const overflow = await sheet.locator('.lys-head').evaluate(el => el.scrollWidth - el.clientWidth)
			expect.soft(overflow, `${mode}: nothing is pushed out of the header`).toBeLessThanOrEqual(0)
			await expect(sheet.getByRole('button', { name: '닫기' })).toBeInViewport()

			const close = await box('.lys-x')
			expect.soft(head.x + head.width - (close.x + close.width), `${mode}: 닫기 is at the right edge`).toBeLessThanOrEqual(24)
			expect.soft(close.y - head.y, `${mode}: 닫기 is at the top`).toBeLessThanOrEqual(20)
			expect.soft(close.y + close.height, `${mode}: 닫기 is above the toolbar`).toBeLessThanOrEqual((await box('.lys-seg')).y)
			expect.soft(title.x + title.width, `${mode}: the title stops before 닫기`).toBeLessThanOrEqual(close.x)
		}
	})
}
