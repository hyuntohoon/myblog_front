import type { Page, Request, Route } from '@playwright/test'
import type { components } from '../src/lib/api.gen'
import type { ApiMock } from './fixtures'
import { meMember } from './data'
import { expect, test } from './fixtures'

// The playback bar against a Spotify that remembers what it was told: the mock
// keeps one player (song, position, device, volume) and answers every read from it.

type Buckets = components['schemas']['Backend_BucketsResponse']

const SONG_MS = 180_000
const PHONE = 'phone'
const SONGS = ['Freddie Freeloader', 'Blue in Green', 'All Blues']
const spotifyId = (n: number) => `song${n}`

function queueOf(count: number) {
	return {
		buckets: [{
			id: '00000000-0000-4000-8000-0000000000d0',
			name: 'Playback',
			kind: 'playback_queue',
			type: 'playback',
			is_done: false,
			is_public: false,
			position: 0,
			research_mode: 'off',
			items: SONGS.slice(0, count).map((title, n) => ({
				id: `00000000-0000-4000-8000-0000000000e${n}`,
				item_type: 'playback',
				track_id: `00000000-0000-4000-8000-0000000000f${n}`,
				spotify_uri: `spotify:track:${spotifyId(n)}`,
				position: n,
				status: 'queued',
				already_reviewed: false,
				prep_tonight: false,
				research_selected: false,
				track: { id: `00000000-0000-4000-8000-0000000000f${n}`, title, artist_names: ['Miles Davis'], duration_sec: SONG_MS / 1000 },
			})),
		}],
	} satisfies Buckets
}

interface Answer { status: number, json?: unknown }

class SpotifyMock {
	song = 0
	playing = true
	volume = 50
	/** How long the device takes to start a song after it accepted the play. */
	startDelayMs = 0
	/** Answers a command instead of the player; `null` lets it through. May take its time. */
	intercept: (command: string) => Promise<Answer | null> | Answer | null = () => null
	readonly commands: string[] = []
	private startedAt = Date.now() - 60_000
	private heldMs = 0

	positionMs(): number {
		return this.playing ? Math.max(0, Date.now() - this.startedAt) : this.heldMs
	}

	sent(command: string) {
		return this.commands.filter(c => c === command)
	}

	hold() {
		this.heldMs = this.positionMs()
		this.playing = false
	}

	private apply(command: string, url: URL, req: Request): Answer {
		if (command === 'pause') {
			this.hold()
		}
		else if (command === 'play') {
			const uri = (req.postDataJSON() as { uris?: string[] } | null)?.uris?.[0]
			this.startedAt = uri ? Date.now() + this.startDelayMs : Date.now() - this.heldMs
			this.song = uri ? Number(uri.at(-1)) : this.song
			this.playing = true
		}
		else if (command === 'volume') {
			this.volume = Number(url.searchParams.get('volume_percent'))
		}
		return { status: 204 }
	}

	private read(): Answer {
		return {
			status: 200,
			json: {
				is_playing: this.playing,
				progress_ms: this.positionMs(),
				device: { id: PHONE, name: PHONE, volume_percent: this.volume },
				shuffle_state: false,
				repeat_state: 'off',
				context: null,
				item: { id: spotifyId(this.song), uri: `spotify:track:${spotifyId(this.song)}`, type: 'track', duration_ms: SONG_MS, name: SONGS[this.song], artists: [], album: null },
			},
		}
	}

	private async answer(req: Request, url: URL): Promise<Answer> {
		if (url.pathname === '/v1/me/tracks/contains')
			return { status: 200, json: [false] }
		if (url.pathname === '/v1/me/player' && req.method() === 'GET')
			return this.read()
		if (url.pathname === '/v1/me/player/devices')
			return { status: 200, json: { devices: [{ id: PHONE, name: PHONE, type: 'Smartphone', is_active: true }] } }
		const command = url.pathname.split('/').at(-1)!
		this.commands.push(command)
		return await this.intercept(command) ?? this.apply(command, url, req)
	}

	/** Must run after the `api` fixture is installed: the newest route wins. */
	async install(page: Page): Promise<void> {
		await page.route('https://api.spotify.com/**', async (route: Route) => {
			const req = route.request()
			const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, PUT, POST, DELETE' }
			if (req.method() === 'OPTIONS')
				return route.fulfill({ status: 204, headers })
			const { status, json } = await this.answer(req, new URL(req.url()))
			// The app may have given up on this request, or the test may be over.
			await route.fulfill({ status, headers: { ...headers, 'content-type': 'application/json' }, body: json === undefined ? '' : JSON.stringify(json) }).catch(() => {})
		})
	}
}

/** Home with `count` songs queued and song `song` already sounding on the phone. */
async function openPlaying(page: Page, api: ApiMock, count: number, song: number) {
	const spotify = new SpotifyMock()
	spotify.song = song
	await spotify.install(page)
	api
		.on('GET', '/api/me', { json: meMember })
		.on('GET', '/api/buckets', { json: queueOf(count) })
		.on('GET', '/api/playback/spotify-token', { json: { access_token: 'e2e', expires_in: 3600 } })
	await page.goto('/')
	const bar = page.getByRole('region', { name: '재생 바' })
	await expect(bar).toContainText(SONGS[song])
	await expect(bar.getByRole('button', { name: '일시정지' })).toBeEnabled()
	return { spotify, bar }
}

const FAILED = '조작하지 못했어요. 잠시 후 다시 시도해 주세요'
const RESTRICTED = { status: 403, json: { error: { status: 403, message: 'Player command failed: Restriction violated', reason: 'UNKNOWN' } } }

test('다음 on the last song stops the sound, then the bar goes away', async ({ page, api }) => {
	const { spotify, bar } = await openPlaying(page, api, 2, 1)
	await bar.getByRole('button', { name: '다음 곡' }).click()

	await expect(bar).toHaveCount(0)
	expect(spotify.commands).toEqual(['pause'])
	expect(spotify.playing).toBe(false)
})

test('다음 on the last song keeps the bar and says so when the pause fails', async ({ page, api }) => {
	const { spotify, bar } = await openPlaying(page, api, 2, 1)
	spotify.intercept = () => ({ status: 500 })
	await bar.getByRole('button', { name: '다음 곡' }).click()

	await expect(bar.getByRole('status')).toHaveText(FAILED)
	await expect(bar).toContainText(SONGS[1])
	await expect(bar.getByRole('button', { name: '일시정지' })).toBeEnabled()
	expect(spotify.commands).toEqual(['pause'])
})

test('after 다음 the shown position is the device\'s, not the time since the press', async ({ page, api }) => {
	const { spotify, bar } = await openPlaying(page, api, 3, 1)
	spotify.startDelayMs = 1_200
	await bar.getByRole('button', { name: '다음 곡' }).click()
	await expect(bar).toContainText(SONGS[2])

	const position = bar.getByRole('slider', { name: '재생 위치' })
	const aheadMs = async () => Number(await position.getAttribute('aria-valuenow')) - spotify.positionMs()
	// The guess counts from the press, so it runs ahead of the late device…
	await expect.poll(aheadMs, { intervals: [50] }).toBeGreaterThan(700)
	// …until the one read after the skip.
	await expect.poll(aheadMs, { intervals: [50] }).toBeLessThan(500)
	expect(spotify.sent('play')).toHaveLength(1)
})

test('a pause Spotify refuses because it is already paused shows as paused', async ({ page, api }) => {
	const { spotify, bar } = await openPlaying(page, api, 2, 0)
	spotify.intercept = (command) => {
		if (command !== 'pause')
			return null
		spotify.hold() // paused on the phone a moment ago
		return RESTRICTED
	}
	await bar.getByRole('button', { name: '일시정지' }).click()

	await expect(bar.getByRole('button', { name: '재생', exact: true })).toBeEnabled()
	await expect(bar.getByRole('button', { name: '다음 곡' })).toBeEnabled()
	await expect(bar.getByRole('status')).toHaveCount(0)
})

test('the volume thumb follows the pointer and returns when the request fails', async ({ page, api }) => {
	const { spotify, bar } = await openPlaying(page, api, 2, 0)
	const volume = bar.getByRole('slider', { name: '볼륨' })
	await expect(volume).toHaveValue('50')
	// The bar slides up when it appears; measure it where it comes to rest.
	await expect(page.locator('.global-playback-bar.is-entering')).toHaveCount(0)
	let fail = () => {}
	const failed = new Promise<void>((resolve) => {
		fail = resolve
	})
	spotify.intercept = async () => {
		await failed
		return { status: 500 }
	}

	const box = (await volume.boundingBox())!
	const y = box.y + box.height / 2
	await page.mouse.move(box.x + box.width / 2, y)
	await page.mouse.down()
	await page.mouse.move(box.x + box.width * 0.7, y)
	await expect.poll(() => spotify.sent('volume').length).toBe(1)
	await page.mouse.move(box.x + box.width - 1, y)
	await expect(volume).toHaveValue('100')
	expect(spotify.sent('volume')).toHaveLength(1)
	await page.mouse.up()

	fail()
	await expect(volume).toHaveValue('50')
	expect(spotify.sent('volume')).toHaveLength(2)
})
