// In-page URL writes must stay visible to Astro's ClientRouter: it ignores a pop
// onto an entry with a null state, and reads direction from `state.index`.
import { act, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { POPSTATE_CLAIM } from './entityEvents'
import { indexAfter, pushPageUrl, replacePageUrl, usePagePop } from './pageHistory'

const router = vi.fn()
// layout.astro's inline bridge, then the router's own listener, in page order.
function bridge(e: PopStateEvent) {
	if (!window.dispatchEvent(new CustomEvent(POPSTATE_CLAIM, { cancelable: true, detail: e.state })))
		e.stopImmediatePropagation()
}

function Page({ onPop }: { onPop: () => void }) {
	usePagePop(onPop)
	return null
}

/** The router landed on a page: numbers the entry, then announces it. */
function arrive(index: number, url: string, how: 'pushState' | 'replaceState' = 'pushState') {
	window.history[how]({ index, scrollX: 0, scrollY: 0 }, '', url)
	document.dispatchEvent(new Event('astro:after-swap'))
}

beforeEach(() => {
	router.mockReset()
	vi.stubGlobal('scrollTo', vi.fn())
	window.addEventListener('popstate', bridge)
	window.addEventListener('popstate', router)
	arrive(3, '/list/', 'replaceState')
})

afterEach(() => {
	window.removeEventListener('popstate', bridge)
	window.removeEventListener('popstate', router)
	vi.unstubAllGlobals()
})

describe('writing the URL', () => {
	it('keeps the router state when replacing', () => {
		replacePageUrl('/list/?type=ep')
		expect(window.location.search).toBe('?type=ep')
		expect(window.history.state).toEqual({ index: 3, scrollX: 0, scrollY: 0 })
	})

	it('leaves an entry alone when its URL does not change', () => {
		window.history.replaceState({ index: 3, scrollX: 0, scrollY: 9, albumOverlay: {} }, '')
		replacePageUrl('/list/')
		expect(window.history.state.albumOverlay).toEqual({})
	})

	it('numbers pushed entries upward but below the router\'s next entry', () => {
		let last = 3
		for (let i = 0; i < 200; i++) {
			pushPageUrl(`/list/?p=${i}`)
			const { index } = window.history.state
			expect(index).toBeGreaterThan(last)
			expect(index).toBeLessThan(4)
			last = index
		}
		expect(indexAfter(4)).toBeGreaterThan(4)
	})
})

describe('back and forward', () => {
	it('gives a pop inside the page to the page, not the router', async () => {
		const onPop = vi.fn()
		render(<Page onPop={onPop} />)
		pushPageUrl('/list/?p=2')

		act(() => window.history.back())
		await waitFor(() => expect(onPop).toHaveBeenCalledTimes(1))
		expect(window.location.search).toBe('')
		act(() => window.history.forward())
		await waitFor(() => expect(onPop).toHaveBeenCalledTimes(2))
		expect(router).not.toHaveBeenCalled()
	})

	it('leaves a return from another page to the router', async () => {
		pushPageUrl('/list/?p=2')
		arrive(4, '/artist/')
		const onPop = vi.fn()
		render(<Page onPop={onPop} />)

		act(() => window.history.back())
		await waitFor(() => expect(router).toHaveBeenCalledTimes(1))
		expect(onPop).not.toHaveBeenCalled()
		expect(router.mock.calls[0][0].state).not.toBeNull()
	})

	it('leaves a pop across a real navigation of the same path to the router', async () => {
		arrive(4, '/list/?q=b')
		const onPop = vi.fn()
		render(<Page onPop={onPop} />)

		act(() => window.history.back())
		await waitFor(() => expect(router).toHaveBeenCalledTimes(1))
		expect(onPop).not.toHaveBeenCalled()
	})
})
