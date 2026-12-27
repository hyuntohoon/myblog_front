// P8 — the dropdown with the real search hook: 검색 결과 없음 is an answer, so it
// may only appear once the search for the text in the field has come back.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import HeaderSearch from './HeaderSearch'

vi.mock('@lib/reviewIndex', () => ({ loadReviews: () => Promise.resolve([]), filterReviews: () => [] }))

const EMPTY = { ok: true, status: 200, json: async () => ({ albums: [], artists: [], tracks: [] }) }
let answers: Array<() => void>

function typeQuery(value: string) {
	fireEvent.change(screen.getByLabelText('검색'), { target: { value } })
}
function debounce() {
	return act(async () => {
		await vi.advanceTimersByTimeAsync(200)
	})
}
function answer() {
	return act(async () => {
		answers.at(-1)!()
		await vi.advanceTimersByTimeAsync(0)
	})
}

beforeEach(() => {
	vi.useFakeTimers()
	window.history.replaceState(null, '', '/')
	answers = []
	vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => new Promise((resolve, reject) => {
		answers.push(() => resolve(EMPTY))
		init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
	})))
})
afterEach(() => {
	vi.useRealTimers()
	vi.unstubAllGlobals()
})

it('reports no results only after the search has answered', async () => {
	render(<HeaderSearch />)
	typeQuery('blue')
	screen.getByText('검색 중…')
	await debounce()
	screen.getByText('검색 중…')
	await answer()
	screen.getByText(/검색 결과 없음/)

	typeQuery('blues')
	expect(screen.queryByText(/검색 결과 없음/)).toBeNull()
	screen.getByText('검색 중…')
})

it('does not drop a running search when the text changes and changes back', async () => {
	render(<HeaderSearch />)
	typeQuery('blue')
	await debounce()
	typeQuery('blues')
	typeQuery('blue')
	await debounce()
	expect(screen.queryByText(/검색 결과 없음/)).toBeNull()
	await answer()
	screen.getByText(/검색 결과 없음/)
})
