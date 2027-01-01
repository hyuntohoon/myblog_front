// Where web fonts come from. The family stacks are in the fonts*.css files, the
// <head> tags in WebFonts.astro. Client code imports this file, so `astro/config`
// stays a type import.
import type { fontProviders } from 'astro/config'

/** The UI sans, which Astro downloads at build time and serves itself. */
export const SANS_VAR = '--font-plex-sans'

/** `experimental.fonts` for astro.config.ts, which passes its font providers in. */
export function astroFonts(providers: typeof fontProviders) {
	return [
		{
			provider: providers.google(),
			name: 'IBM Plex Sans',
			weights: ['400', '500', '600'] as [string, ...string[]],
			subsets: ['latin'] as [string, ...string[]],
			cssVariable: SANS_VAR,
		},
	]
}

export const GOOGLE_FONTS_ORIGIN = 'https://fonts.googleapis.com'
export const GOOGLE_FONT_FILES_ORIGIN = 'https://fonts.gstatic.com'

/** The stylesheet for one or more css2 `family=` values. */
export function googleFontsHref(...families: string[]): string {
	return `${GOOGLE_FONTS_ORIGIN}/css2?${families.map(family => `family=${family}`).join('&')}&display=swap`
}

/** Newsreader, Noto Serif KR and IBM Plex Mono, for the pages with a site layout. */
export const EDITORIAL_FONTS_HREF = googleFontsHref(
	'Newsreader:ital,opsz,wght@0,6..72,400;0,6..72,500;0,6..72,600;0,6..72,700;1,6..72,400;1,6..72,500;1,6..72,600',
	'Noto+Serif+KR:wght@400;500;600;700',
	'IBM+Plex+Mono:wght@400;500',
)
