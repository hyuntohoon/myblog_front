// Audit #16 filters on /releases: type (전체 · 앨범·EP · 싱글) and status
// (전체 · ★ 확정 · 예고) chips narrow the fetched month in both views, carry
// faceted counts, and round-trip through the query string (defaults omitted).
import { POPSTATE_CLAIM } from '@lib/entityEvents'
import { replacePageUrl } from '@lib/pageHistory'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ReleaseCalendar, { filterDays } from './ReleaseCalendar'

vi.mock('@lib/albumDetail', () => ({ prefetchAlbumDetail: vi.fn() }))
vi.mock('@lib/spotifyCatalog', () => ({ resolveDbAlbumId: vi.fn(() => Promise.resolve(null)) }))

const MONTH = '2026-03' // a past month: every row renders, no '오늘' rule mid-list

function ev(title: string, release_type: string, status: string, date = `${MONTH}-10`) {
  return {
	artist_id: `ar-${title}`,
	artist_name: `Artist ${title}`,
	artist_popularity: 60,
	release_date: date,
	release_type,
	sources: ['itunes'],
	spotify_album_id: null,
	status,
	title,
}
}

const DATA = {
	date_from: `${MONTH}-01`,
	date_to: `${MONTH}-31`,
	total: 5,
	days: [
		{ date: `${MONTH}-10`, events: [ev('LP One', 'album', 'released'), ev('Single One', 'single', 'released')] },
		{ date: `${MONTH}-17`, events: [ev('EP One', 'ep', 'announced', `${MONTH}-17`), ev('Single Two', 'single', 'announced', `${MONTH}-17`)] },
		{ date: `${MONTH}-24`, events: [ev('Odd One', 'other', 'announced', `${MONTH}-24`)] },
	],
}

function mount(query: string, data: unknown = DATA) {
	window.history.replaceState(null, '', `/releases/?month=${MONTH}${query}`)
	vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve(data) })))
	render(<ReleaseCalendar />)
}

const typeGroup = () => screen.getByRole('group', { name: '유형 필터' })
const statusGroup = () => screen.getByRole('group', { name: '상태 필터' })
const chip = (group: HTMLElement, name: RegExp) => within(group).getByRole('button', { name })

beforeEach(() => {
	vi.unstubAllGlobals()
})

describe('filterDays', () => {
	it('groups album + ep, leaves other only under 전체, and drops emptied days', () => {
		const days = filterDays(DATA.days, 'album', 'all')
		expect(days.map(d => d.date)).toEqual([`${MONTH}-10`, `${MONTH}-17`])
		expect(days.flatMap(d => d.events?.map(e => e.title))).toEqual(['LP One', 'EP One'])
		expect(filterDays(DATA.days, 'single', 'announced').flatMap(d => d.events?.map(e => e.title))).toEqual(['Single Two'])
		expect(filterDays(DATA.days, 'all', 'all')).toBe(DATA.days)
	})
})

describe('releaseCalendar filters (audit #16)', () => {
	it('defaults to 전체/전체 with every event shown and faceted counts', async () => {
		mount('')
		expect(await screen.findByText('Odd One')).toBeInTheDocument()
		expect(chip(typeGroup(), /^전체/)).toHaveAttribute('aria-pressed', 'true')
		expect(chip(statusGroup(), /^전체/)).toHaveAttribute('aria-pressed', 'true')
		expect(chip(typeGroup(), /앨범·EP/)).toHaveTextContent('앨범·EP2')
		expect(chip(typeGroup(), /싱글/)).toHaveTextContent('싱글2')
		expect(chip(statusGroup(), /확정/)).toHaveTextContent('★ 확정2')
		expect(chip(statusGroup(), /예고/)).toHaveTextContent('예고3')
		expect(screen.getByText('MARCH · 5 RELEASES')).toBeInTheDocument()
		expect(screen.getByRole('button', { name: '싱글 2건' })).toBeInTheDocument()
	})

	it('narrows the ledger, recounts the other row, and writes the query string', async () => {
		mount('')
		await screen.findByText('Odd One')
		fireEvent.click(chip(typeGroup(), /싱글/))
		expect(screen.getByText('Single One')).toBeInTheDocument()
		expect(screen.getByText('Single Two')).toBeInTheDocument()
		expect(screen.queryByText('LP One')).toBeNull()
		expect(screen.queryByText('Odd One')).toBeNull()
		expect(screen.getByText('MARCH · 2 / 5 RELEASES')).toBeInTheDocument()
		// status counts now reflect singles only
		expect(chip(statusGroup(), /확정/)).toHaveTextContent('★ 확정1')
		expect(chip(statusGroup(), /예고/)).toHaveTextContent('예고1')
		expect(new URLSearchParams(window.location.search).get('type')).toBe('single')

		fireEvent.click(chip(statusGroup(), /확정/))
		expect(screen.getByText('Single One')).toBeInTheDocument()
		expect(screen.queryByText('Single Two')).toBeNull()
		expect(new URLSearchParams(window.location.search).get('status')).toBe('released')
		// type counts now reflect 확정 only
		expect(chip(typeGroup(), /앨범·EP/)).toHaveTextContent('앨범·EP1')
		expect(chip(typeGroup(), /싱글/)).toHaveTextContent('싱글1')
		expect(chip(typeGroup(), /^전체/)).toHaveTextContent('전체2')

		fireEvent.click(chip(typeGroup(), /^전체/))
		fireEvent.click(chip(statusGroup(), /^전체/))
		const sp = new URLSearchParams(window.location.search)
		expect(sp.has('type')).toBe(false)
		expect(sp.has('status')).toBe(false)
	})

	it('restores filters from the URL', async () => {
		mount('&type=album&status=announced')
		expect(await screen.findByText('EP One')).toBeInTheDocument()
		expect(screen.queryByText('LP One')).toBeNull()
		expect(chip(typeGroup(), /앨범·EP/)).toHaveAttribute('aria-pressed', 'true')
		expect(chip(statusGroup(), /예고/)).toHaveAttribute('aria-pressed', 'true')
	})

	it('ignores unknown filter values', async () => {
		mount('&type=bogus&status=nope')
		expect(await screen.findByText('Odd One')).toBeInTheDocument()
		expect(chip(typeGroup(), /^전체/)).toHaveAttribute('aria-pressed', 'true')
	})

	it('applies to the grid view: only matching days are buttons', async () => {
		mount('&view=grid&type=album')
		expect(await screen.findByRole('button', { name: /3월 10일 .* 발매 1건/ })).toBeInTheDocument()
		expect(screen.getByRole('button', { name: /3월 17일 .* 발매 1건/ })).toBeInTheDocument()
		expect(screen.queryByRole('button', { name: /3월 24일/ })).toBeNull()
	})

	it('says the filter, not the month, is empty', async () => {
		mount('&type=album', { ...DATA, days: [{ date: `${MONTH}-10`, events: [ev('Single One', 'single', 'released')] }] })
		expect(await screen.findByText('이 달엔 고른 조건에 맞는 발매가 없습니다.')).toBeInTheDocument()
		expect(screen.queryByText('이 달엔 알려진 발매가 없습니다.')).toBeNull()
		fireEvent.click(chip(typeGroup(), /^전체/))
		expect(screen.getByText('Single One')).toBeInTheDocument()
	})
})

describe('store suffix beside a type tag', () => {
	const one = (title: string, type: string) => ({ ...DATA, total: 1, days: [{ date: `${MONTH}-10`, events: [ev(title, type, 'announced')] }] })

	it('shows the title without " - EP" when the row is tagged EP', async () => {
		mount('', one('DOOM DACA - EP', 'ep'))
		expect(await screen.findByText('DOOM DACA')).toBeInTheDocument()
		expect(screen.queryByText('DOOM DACA - EP')).not.toBeInTheDocument()
	})

	it('keeps it when the tag says something else', async () => {
		mount('', one('DOOM DACA - EP', 'single'))
		expect(await screen.findByText('DOOM DACA - EP')).toBeInTheDocument()
	})
})

describe('releaseCalendar months are Back steps (UX audit 2026-12-25)', () => {
	const claim = () => window.dispatchEvent(new CustomEvent(POPSTATE_CLAIM, { cancelable: true }))
	beforeEach(() => {
		vi.stubGlobal('scrollTo', vi.fn())
		window.addEventListener('popstate', claim)
	})
	afterEach(() => window.removeEventListener('popstate', claim))

	it('goes back to the previous month and forward again, on one entry per change', async () => {
		window.history.replaceState({ index: 5, scrollX: 0, scrollY: 0 }, '', '/releases/')
		replacePageUrl(`/releases/?month=${MONTH}`)
		vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve(DATA) })))
		render(<ReleaseCalendar />)
		await screen.findByText('Odd One')
		const length = window.history.length

		fireEvent.click(screen.getByRole('button', { name: /다음/ }))
		await screen.findByText(/^APRIL ·/)
		expect(window.location.search).toBe('?month=2026-04')
		expect(window.history.length).toBe(length + 1)
		expect(window.history.state.index).toBeGreaterThan(5)

		act(() => window.history.back())
		await waitFor(() => expect(screen.getByText(/^MARCH ·/)).toBeInTheDocument())
		expect(window.location.search).toBe(`?month=${MONTH}`)

		act(() => window.history.forward())
		await waitFor(() => expect(screen.getByText(/^APRIL ·/)).toBeInTheDocument())
	})
})

describe('the current month starts at today', () => {
	const DEC = '2026-12'
	const day = (d: string, ...events: [title: string, type: string, status?: string][]) =>
		({ date: `${DEC}-${d}`, events: events.map(([t, type, status = 'announced']) => ev(t, type, status, `${DEC}-${d}`)) })
	const DECEMBER = [
		day('01', ['First Single', 'single'], ['First LP', 'album', 'released']),
		day('24', ['Eve Single', 'single']),
		day('25', ['Today LP', 'album']),
		day('31', ['Last Single', 'single']),
	]
	const NEXT = [{ date: '2027-01-08', events: [ev('January LP', 'album', 'announced', '2027-01-08')] }]

	function open(date: number, days: unknown[] = DECEMBER, query = '', hour = 12) {
		vi.useFakeTimers({ toFake: ['Date'] })
		vi.setSystemTime(new Date(2026, 11, date, hour, 30))
		window.history.replaceState(null, '', `/releases/${query}`)
		vi.stubGlobal('scrollBy', vi.fn())
		vi.stubGlobal('fetch', vi.fn((url: string) => Promise.resolve({
			ok: true,
			json: () => Promise.resolve({ ...DATA, days: url.includes(`from=${DEC}`) ? days : NEXT }),
		})))
		return render(<ReleaseCalendar />)
	}
	const fold = () => screen.queryByRole('button', { name: /지난 발매/ })
	/** The list from top to bottom: day numbers, the button, the today line. */
	const list = () => [...document.querySelectorAll('.rcal-day .d-num, .rcal-fold, .rcal-today')].map(e => e.textContent)

	afterEach(() => {
		vi.useRealTimers()
		vi.restoreAllMocks()
		vi.unstubAllGlobals()
	})

	it('folds the days before today behind one button, and opens them above today in order', async () => {
		open(25)
		await screen.findByText('Today LP')
		expect(list()).toEqual(['지난 발매 3건 보기', '오늘 · 12월 25일', '25', '31'])
		expect(fold()).toHaveAttribute('aria-expanded', 'false')

		fireEvent.click(fold()!)
		expect(list()).toEqual(['1', '24', '지난 발매 접기', '오늘 · 12월 25일', '25', '31'])
		expect(fold()).toHaveAttribute('aria-expanded', 'true')
		expect(window.location.search).toBe('')

		fireEvent.click(fold()!)
		expect(list()).toEqual(['지난 발매 3건 보기', '오늘 · 12월 25일', '25', '31'])
	})

	it('scrolls by exactly what opened, so today stays where it was', async () => {
		open(25)
		await screen.findByText('Today LP')
		vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
			const above = [...document.querySelectorAll('.rcal-day')].filter(d => d.compareDocumentPosition(this) & Node.DOCUMENT_POSITION_FOLLOWING)
			return { top: 300 + 100 * above.length } as DOMRect
		})
		fireEvent.click(fold()!)
		expect(window.scrollBy).toHaveBeenLastCalledWith(0, 200)
		fireEvent.click(fold()!)
		expect(window.scrollBy).toHaveBeenLastCalledWith(0, -200)
	})

	it('marks today on a day without releases, then the next day that has some', async () => {
		open(26)
		await screen.findByText('Last Single')
		expect(list()).toEqual(['지난 발매 4건 보기', '오늘 · 12월 26일', '31'])
	})

	// Either side of midnight, a UTC date would be off by one on one of them.
	it.each([[0], [23]])('uses the local date at %i:30', async (hour) => {
		open(25, DECEMBER, '', hour)
		await screen.findByText('Today LP')
		expect(list()).toContain('오늘 · 12월 25일')
	})

	it('has no button on the first day of the month', async () => {
		open(1)
		await screen.findByText('First LP')
		expect(list()).toEqual(['오늘 · 12월 1일', '1', '24', '25', '31'])
	})

	it('keeps only the last day on the last day of the month', async () => {
		open(31)
		await screen.findByText('Last Single')
		expect(list()).toEqual(['지난 발매 4건 보기', '오늘 · 12월 31일', '31'])
	})

	it('shows the past days open when nothing is left from today on', async () => {
		open(31, DECEMBER.slice(0, 3))
		await screen.findByText('Today LP')
		expect(list()).toEqual(['1', '24', '25', '오늘 · 12월 31일'])
	})

	it('counts, drops and opens the past with the active filters', async () => {
		open(25)
		await screen.findByText('Today LP')
		fireEvent.click(chip(typeGroup(), /싱글/))
		expect(list()).toEqual(['지난 발매 2건 보기', '오늘 · 12월 25일', '31'])
		// nothing confirmed from today on → the past is shown open
		fireEvent.click(chip(typeGroup(), /^전체/))
		fireEvent.click(chip(statusGroup(), /확정/))
		expect(list()).toEqual(['1', '오늘 · 12월 25일'])
		// no album announced before today → nothing to fold
		fireEvent.click(chip(statusGroup(), /예고/))
		fireEvent.click(chip(typeGroup(), /앨범·EP/))
		expect(list()).toEqual(['오늘 · 12월 25일', '25'])
	})

	it('leaves other months whole, and comes back to the month as it was left', async () => {
		open(25)
		await screen.findByText('Today LP')
		fireEvent.click(screen.getByRole('button', { name: /다음/ }))
		await screen.findByText('January LP')
		expect(list()).toEqual(['8'])
		fireEvent.click(screen.getByRole('button', { name: /이전/ }))
		await screen.findByText('Today LP')
		expect(list()).toEqual(['지난 발매 3건 보기', '오늘 · 12월 25일', '25', '31'])

		fireEvent.click(fold()!)
		fireEvent.click(screen.getByRole('button', { name: /다음/ }))
		await screen.findByText('January LP')
		expect(window.location.search).toBe('?month=2027-01')
		fireEvent.click(screen.getByRole('button', { name: /이전/ }))
		await screen.findByText('Today LP')
		expect(list()).toContain('지난 발매 접기')
	})

	it('does not fold a past month', async () => {
		open(25, DECEMBER, `?month=${MONTH}`)
		await screen.findByText('January LP')
		expect(fold()).toBeNull()
		expect(document.querySelector('.rcal-today')).toBeNull()
	})

	it('leaves the grid as it was: past days are there, without a button', async () => {
		open(25, DECEMBER, '?view=grid')
		expect(await screen.findByRole('button', { name: /12월 1일 .* 발매 2건/ })).toBeInTheDocument()
		expect(fold()).toBeNull()
	})

	it('puts no date in the built HTML', () => {
		const html = renderToString(<ReleaseCalendar />)
		expect(html).toContain('발매 캘린더')
		expect(html).not.toMatch(/오늘|\d+월|지난 발매/)
	})
})
