// One place that writes the URL from inside a page (query, month, tab, filter).
//
// Astro's ClientRouter keeps `{ index, scrollX, scrollY }` in every history
// entry and IGNORES a pop onto an entry whose state is null. Every in-page
// writer used to pass null, so Back from an artist page to /releases or /search
// changed the address and left the artist page on screen (UX audit 2026-12-25).
// Three rules keep an in-page entry a good router citizen:
//
//  1. Replacing the URL keeps the router's fields; an unchanged URL is not
//     written at all (that would drop what another owner — the album overlay —
//     keeps in the same entry).
//  2. A pushed entry gets an index strictly between this entry and the router's
//     next one. The router counts in a private variable that a push from here
//     cannot advance: reusing `index + 1` would give the next real navigation
//     the same number, and the router would then read Forward as Back.
//  3. A pop between two entries of the page on screen is a state change, not a
//     navigation. It is claimed through POPSTATE_CLAIM (layout.astro), or the
//     router would re-fetch and swap the page under the reader.
import { useEffect, useRef } from 'react'
import { POPSTATE_CLAIM } from './entityEvents'

interface RouterState { index?: number, scrollX?: number, scrollY?: number }

/** Share of the room left before the router's next whole step; see rule 2. */
const INDEX_STEP = 1 / 1024

export function indexAfter(index: number): number {
	return index + (Math.floor(index) + 1 - index) * INDEX_STEP
}

function routerState(): RouterState | null {
	const s = window.history.state as RouterState | null
	return s && typeof s.index === 'number' ? { index: s.index, scrollX: s.scrollX ?? 0, scrollY: s.scrollY ?? 0 } : null
}

function resolve(url: string | URL): URL {
	return new URL(url, window.location.href)
}

/** `/search` and `/search/` are the same page. */
function pathOf(url: { pathname: string }): string {
	return url.pathname.replace(/\/+$/, '') || '/'
}

function pageKey(url: { pathname: string, search: string }): string {
	return pathOf(url) + url.search
}

function currentStep(): number | null {
	const index = routerState()?.index
	return index === undefined ? null : Math.floor(index)
}

/** Path + query of the page actually on screen — on a pop, `location` is already ahead of it. */
let shown = typeof window === 'undefined' ? '' : pageKey(window.location)
/** The router's whole step the page on screen belongs to; in-page entries share it (rule 2). */
let shownStep = typeof window === 'undefined' ? null : currentStep()
/** The router is fetching a page: `shown` is about to be swapped away. */
let routing = false

/** Point the current entry at `url` without leaving a Back step. */
export function replacePageUrl(url: string | URL): void {
	const next = resolve(url)
	if (next.href !== window.location.href)
		window.history.replaceState(routerState(), '', url)
	shown = pageKey(next)
}

/** Add a Back step at `url`. */
export function pushPageUrl(url: string | URL): void {
	const next = resolve(url)
	const from = routerState()
	shownStep = currentStep()
	window.history.pushState(from && { ...from, index: indexAfter(from.index!), scrollX: window.scrollX, scrollY: window.scrollY }, '', url)
	shown = pageKey(next)
}

// ── pops inside the page on screen ──────────────────────────────────────────

if (typeof document !== 'undefined') {
	const sync = () => {
		routing = false
		shown = pageKey(window.location)
		shownStep = currentStep()
	}
	document.addEventListener('astro:before-preparation', () => {
		routing = true
	})
	document.addEventListener('astro:after-swap', sync)
	// First load: the router numbers the entry after this module has run.
	document.addEventListener('astro:page-load', sync)
}

/**
 * Run `onPop` when Back/Forward moves between two entries this page wrote. The
 * callback re-reads the URL. A pop that leaves the page, that crosses a real
 * navigation, or that only closes something above the page (same URL) never
 * reaches it.
 */
export function usePagePop(onPop: () => void): void {
	const latest = useRef(onPop)
	latest.current = onPop
	useEffect(() => {
		const path = pathOf(window.location)
		const onClaim = (e: Event) => {
			const arriving = pageKey(window.location)
			const samePage = pathOf(window.location) === path && shown.split('?')[0] === path
			if (routing || !samePage || arriving === shown || currentStep() !== shownStep)
				return
			e.preventDefault()
			shown = arriving
			latest.current()
			// The router restores scroll on the pops it handles; this one is ours.
			const { scrollX = 0, scrollY = 0 } = routerState() ?? {}
			requestAnimationFrame(() => window.scrollTo(scrollX, scrollY))
		}
		window.addEventListener(POPSTATE_CLAIM, onClaim)
		return () => window.removeEventListener(POPSTATE_CLAIM, onClaim)
	}, [])
}
