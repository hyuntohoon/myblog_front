// A slow album answer for one review used to land in the next review's track list:
// ClientRouter keeps the document, so the old request outlives its page.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import './albumDetail.fetch.client'

const answers = new Map<string, () => void>()
const shown = vi.fn()
const onDetail = (e: Event) => shown((e as CustomEvent).detail.id)
const settle = () => new Promise(resolve => setTimeout(resolve, 0))

function visit(albumId: string) {
	document.body.innerHTML = `<div id="music-section" data-album-ids='["${albumId}"]'></div>`
	document.dispatchEvent(new Event('astro:page-load'))
}

beforeEach(() => {
	sessionStorage.clear()
	vi.stubGlobal('fetch', vi.fn((url: string) => new Promise((resolve) => {
		const id = url.split('/').pop()!
		answers.set(id, () => resolve({ ok: true, json: async () => ({ id }) }))
	})))
	window.addEventListener('album:detail', onDetail)
})
afterEach(() => {
	window.removeEventListener('album:detail', onDetail)
	vi.unstubAllGlobals()
})

it('drops an album answer that arrives after the reader moved to another review', async () => {
	visit('album-a')
	visit('album-b')
	answers.get('album-b')!()
	await settle()
	answers.get('album-a')!()
	await settle()

	expect(shown.mock.calls).toEqual([['album-b']])
})
