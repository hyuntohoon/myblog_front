// The reader's lyric typeface: one choice for Latin text, one for Korean. The two
// are split by the browser, character by character — Latin family first, Korean
// second, then the surface's own stack for anything neither one has.
//
// `''` is 기본: the surface keeps the look it had before this setting existed.
import { useEffect, useState, useSyncExternalStore } from 'react'
import { googleFontsHref, SANS_VAR } from '../../../design/fonts'

export interface LyricFont {
	/** Family name as Google Fonts serves it; '' = 기본. */
	family: string
	label: string
	note: string
	/** The css2 `family=` value; '' = nothing to load. */
	css: string
}

const DEFAULT_FONT: LyricFont = { family: '', label: '기본', note: '지금 그대로', css: '' }

export const EN_FONTS: LyricFont[] = [
	DEFAULT_FONT,
	{ family: 'IBM Plex Sans', label: 'IBM Plex Sans', note: '간결한 고딕', css: 'IBM+Plex+Sans:wght@400;500;700' },
	{ family: 'Inter', label: 'Inter', note: '또렷한 고딕', css: 'Inter:wght@400;500;700' },
	{ family: 'Newsreader', label: 'Newsreader', note: '사이트 본문 글꼴', css: 'Newsreader:opsz,wght@6..72,400;6..72,500;6..72,700' },
	{ family: 'Playfair Display', label: 'Playfair Display', note: '굵기 차이가 큰 명조', css: 'Playfair+Display:wght@400;500;700' },
	{ family: 'Caveat', label: 'Caveat', note: '손글씨', css: 'Caveat:wght@400;500;700' },
]

export const KO_FONTS: LyricFont[] = [
	DEFAULT_FONT,
	{ family: 'Noto Sans KR', label: '본고딕', note: '단정한 고딕', css: 'Noto+Sans+KR:wght@400;500;700' },
	{ family: 'IBM Plex Sans KR', label: '플렉스 산스', note: '간결한 고딕', css: 'IBM+Plex+Sans+KR:wght@400;500;700' },
	{ family: 'Noto Serif KR', label: '본명조', note: '사이트 본문 글꼴', css: 'Noto+Serif+KR:wght@400;500;700' },
	{ family: 'Gowun Batang', label: '고운바탕', note: '부드러운 명조', css: 'Gowun+Batang:wght@400;700' },
	{ family: 'Nanum Pen Script', label: '나눔펜', note: '손글씨', css: 'Nanum+Pen+Script' },
]

const LISTS = { en: EN_FONTS, ko: KO_FONTS }
const KEYS = { en: 'lyric:font-en', ko: 'lyric:font-ko' } as const
export type LyricScript = keyof typeof KEYS
type Choice = Record<LyricScript, string>

const listeners = new Set<() => void>()
let choice: Choice | null = null

/** A stored name this build does not offer reads as 기본. */
function read(script: LyricScript): string {
	try {
		const stored = localStorage.getItem(KEYS[script])
		return LISTS[script].some(f => f.family === stored) ? stored! : ''
	}
	catch {
		return ''
	}
}

function snapshot(): Choice {
	choice ??= { en: read('en'), ko: read('ko') }
	return choice
}

function onStorage(e: StorageEvent) {
	if (e.key !== null && e.key !== KEYS.en && e.key !== KEYS.ko)
		return
	choice = null
	listeners.forEach(fn => fn())
}

function subscribe(fn: () => void): () => void {
	if (listeners.size === 0) {
		// Another tab may have written while nothing here was listening.
		const now = { en: read('en'), ko: read('ko') }
		if (choice && (choice.en !== now.en || choice.ko !== now.ko))
			choice = now
		window.addEventListener('storage', onStorage)
	}
	listeners.add(fn)
	return () => {
		listeners.delete(fn)
		if (listeners.size === 0)
			window.removeEventListener('storage', onStorage)
	}
}

export function pickLyricFont(next: Partial<Choice>): void {
	choice = { ...snapshot(), ...next }
	try {
		for (const script of ['en', 'ko'] as const) {
			if (choice[script])
				localStorage.setItem(KEYS[script], choice[script])
			else localStorage.removeItem(KEYS[script])
		}
	}
	catch { /* storage unavailable: the choice lasts for this page only */ }
	listeners.forEach(fn => fn())
}

/** Add the stylesheets for these fonts once. The browser then fetches only the slices it draws. */
export function loadLyricFonts(fonts: LyricFont[]): void {
	for (const { family, css } of fonts) {
		if (!css || document.head.querySelector(`link[data-lyric-font="${family}"]`))
			continue
		const link = document.createElement('link')
		link.rel = 'stylesheet'
		link.href = googleFontsHref(css)
		link.dataset.lyricFont = family
		document.head.append(link)
	}
}

export type LyricSurface = 'viewer' | 'sheet' | 'mini'

/**
 * The Latin family a surface draws by default. Needed only when the Korean font
 * alone is chosen: every Korean font here carries Latin letters too, and would
 * otherwise take them over.
 */
function defaultLatin(surface: LyricSurface): string {
	if (surface === 'sheet')
		return '"Newsreader"'
	if (surface === 'mini')
		return '"Lyric Mini Latin"'
	// Astro names its self-hosted Plex with a hash, so read it from the token.
	return getComputedStyle(document.documentElement).getPropertyValue(SANS_VAR).split(',')[0].trim() || '"IBM Plex Sans"'
}

/**
 * The value of `--lyric-face`: the families to put IN FRONT of the surface's own
 * stack, trailing comma included, or '' for 기본. The rules read it as
 * `font-family: var(--lyric-face,) <own stack>`.
 */
export function lyricFace({ en, ko }: Choice, surface: LyricSurface): string {
	if (!en && !ko)
		return ''
	return `${en ? `"${en}"` : defaultLatin(surface)},${ko ? `"${ko}",` : ''}`
}

/** The current choice, its `--lyric-face` for one surface, and a counter that moves when a font file lands. */
export function useLyricFont(surface: LyricSurface) {
	const current = useSyncExternalStore(subscribe, snapshot, snapshot)
	const { en, ko } = current
	const [loaded, setLoaded] = useState(0)

	useEffect(() => {
		const load = () => loadLyricFonts([...EN_FONTS.filter(f => f.family === en), ...KO_FONTS.filter(f => f.family === ko)])
		load()
		// ClientRouter replaces <head>, and the player outlives the page it opened on.
		document.addEventListener('astro:after-swap', load)
		return () => document.removeEventListener('astro:after-swap', load)
	}, [en, ko])

	// Line heights change when a font arrives, so callers that measure re-measure on this.
	useEffect(() => {
		const fonts = document.fonts
		// The viewer's 기본 Korean face is a web font too, so it always listens.
		if (!fonts?.addEventListener || (!en && !ko && surface !== 'viewer'))
			return
		const onDone = () => setLoaded(n => n + 1)
		fonts.addEventListener('loadingdone', onDone)
		return () => fonts.removeEventListener('loadingdone', onDone)
	}, [en, ko, surface])

	return { en, ko, face: lyricFace(current, surface), loaded }
}
