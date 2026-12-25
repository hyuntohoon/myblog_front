import { meOwner } from './data'
import { expect, test } from './fixtures'

// The draft lives in localStorage, so a server-rendered writer never matched the
// first client render. The fixture fails a test on any uncaught page error.
test('a saved draft opens without a render error and publishes with its album, artists and category', async ({ page, api }) => {
	const bodies: unknown[] = []
	api.on('GET', '/api/me', { json: meOwner }).on('GET', '/api/posts', { json: [] }).on('PUT', '/api/posts/post-1', (req) => {
			bodies.push(req.postDataJSON())
			return { json: { id: 'post-1', slug: 'draft' } }
		}).on('POST', '/api/publish', { status: 500, json: {} })
	await page.addInitScript(() => localStorage.setItem('lowfreq-draft', JSON.stringify({
		subject: { id: 'album-1', title: 'Album', cover_url: null, release_date: null, artists: [{ id: 'artist-1', name: 'Artist' }], tracks: [], kind: 'album' },
		score: 4,
		headline: '초안',
		dek: '',
		body: '본문',
		section: '에세이',
		publishDate: '2026-12-25',
		recommendedTrackIds: ['track-1'],
		lastSaved: '10:00',
		dbPostId: 'post-1',
	})))
	await page.goto('/write/')
	await page.getByRole('button', { name: '발행', exact: true }).click()
	await page.getByRole('button', { name: '발행 →' }).click()
	await expect.poll(() => bodies.length).toBeGreaterThan(0)
	expect(bodies[0]).toMatchObject({ status: 'published', album_ids: ['album-1'], artist_ids: ['artist-1'], category: '에세이' })
})
