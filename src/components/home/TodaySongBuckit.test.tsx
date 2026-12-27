import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ENT_OPEN_ALBUM } from '@lib/entityEvents'

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn(), fetch: vi.fn() }))
vi.mock('@lib/api', () => ({ apiFetch: mocks.apiFetch }))
vi.mock('@lib/owner', () => ({ isOwnerUser: () => Promise.resolve(true) }))
vi.mock('./TodaySongPicker', () => ({ default: () => null }))

const { default: TodaySongBuckit } = await import('./TodaySongBuckit')
const { default: TodayPickHistory } = await import('./TodayPickHistory')

const PICK = {
	id: 'pick-1',
	album_id: 'album-1',
	track_id: 'track-1',
	title: 'So What',
	artist: 'Miles Davis',
	artist_id: null,
	cover_url: null,
	pick_date: '2026-12-01',
}
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body })
const opened = vi.fn()
const onOpen = (e: Event) => opened((e as CustomEvent).detail)

beforeEach(() => {
	mocks.apiFetch.mockReset()
	mocks.fetch.mockReset()
	opened.mockReset()
	vi.stubGlobal('fetch', mocks.fetch)
	window.addEventListener(ENT_OPEN_ALBUM, onOpen)
})
afterEach(() => {
	window.removeEventListener(ENT_OPEN_ALBUM, onOpen)
	vi.unstubAllGlobals()
})

// The pick carries no album title, so none is passed: the overlay fills it in.
it('opens the album without the song title as its name', async () => {
	mocks.fetch.mockResolvedValue(ok(PICK))
	render(<TodaySongBuckit />)

	fireEvent.click(await screen.findByRole('button', { name: 'So What' }))
	fireEvent.click(screen.getByTitle('So What · 앨범 보기'))

	expect(opened).toHaveBeenCalledTimes(2)
	for (const [detail] of opened.mock.calls) {
		expect(detail).toMatchObject({ albumId: 'album-1', artist: 'Miles Davis' })
		expect(detail.title).toBeUndefined()
	}
})

it('opens a past pick without the song title as the album name', async () => {
	mocks.fetch.mockResolvedValue(ok([PICK]))
	render(<TodayPickHistory onClose={vi.fn()} />)

	fireEvent.click(await screen.findByRole('button', { name: 'So What' }))
	fireEvent.click(screen.getByRole('button', { name: 'So What 앨범 상세 보기' }))

	expect(opened).toHaveBeenCalledTimes(2)
	for (const [detail] of opened.mock.calls)
		expect(detail.title).toBeUndefined()
})

it('says the history could not be loaded rather than that it is empty', async () => {
	mocks.fetch.mockResolvedValue({ ok: false, status: 503 })
	render(<TodayPickHistory onClose={vi.fn()} />)

	expect(await screen.findByText('불러오지 못했어요.')).toBeInTheDocument()
	expect(screen.queryByText('아직 올린 추천곡이 없어요.')).toBeNull()
})

it('says so when 삭제 fails, and clears it on the next try', async () => {
	mocks.fetch.mockResolvedValue(ok(PICK))
	mocks.apiFetch.mockResolvedValueOnce({ ok: false, status: 503 }).mockResolvedValueOnce({ ok: true, status: 204 })
	render(<TodaySongBuckit />)

	const remove = await screen.findByRole('button', { name: '삭제' })
	fireEvent.click(remove)
	expect(await screen.findByRole('alert')).toHaveTextContent('삭제하지 못했어요. 다시 시도해 주세요.')

	fireEvent.click(remove)
	await waitFor(() => expect(screen.queryByRole('button', { name: 'So What' })).toBeNull())
	expect(screen.queryByRole('alert')).toBeNull()
})
