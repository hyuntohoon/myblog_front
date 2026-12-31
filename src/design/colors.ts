// Colours for places that cannot read a CSS variable: meta tags, the web app
// manifest and canvas. Nothing paints a canvas with a colour of its own today.
// colors.test.ts holds `themeColor` to tokens.css.

/** The page background (`--color-bg` in tokens.css), which the phone browser and the installed app paint around the page. */
export const themeColor = {
	light: '#f5f3ee',
	dark: '#141312',
}

/** The same browser chrome while the lyric viewer is open, one per panel style in lyricsViewer.css. */
export const lyricViewerThemeColor = {
	flat: '#1f4543',
	blur: '#0b0a09',
}
