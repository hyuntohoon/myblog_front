// @vitest-environment node
// FEAT-playback-player-redesign step 0.1 — ratchet guard for the design folder.
// Rules and exceptions are described in ./README.md. Totals per rule are pinned
// in ./baseline.json: a total above it fails, and a total below it fails too, so
// whoever removes a literal lowers the number in the same change. CI separately
// fails a pull request whose baseline is higher than the base branch's.
//
// `DESIGN_GUARD_LIST=1 pnpm test designGuard` prints every hit, to compare
// with the same run on the base branch.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const RULES = ['colorLiteral', 'inlineSvg', 'glyph', 'fontFamily', 'fontSource', 'undefinedVar'] as const
type Rule = (typeof RULES)[number]
interface Hit { rule: Rule, file: string, line: number, text: string }
type Sources = Record<string, string>

// ─── Exceptions (README.md "Exceptions") ────────────────────────────────────

/** Third-party brand colours: Google, Spotify, Kakao. */
const BRAND_COLORS = new Set(['#4285f4', '#34a853', '#fbbc05', '#ea4335', '#1db954', '#fee500', '#191600'])

/** Files whose colours are a palette of their own: lyric viewer, lyric sheet, pocket. */
const PALETTE_FILES = new Set([
	'src/styles/lyricLines.css',
	'src/styles/lyricsSettings.css',
	'src/styles/lyricsSheet.css',
	'src/styles/lyricsViewer.css',
	'src/components/member/pocket/pocket.css',
])

/** The lyric font picker: the fonts a user chooses from. */
const PICKER_FONT_FILES = new Set([
	'src/components/member/lyrics/lyricFont.ts',
	'src/components/member/lyrics/LyricFontPicker.tsx',
	'src/components/member/lyrics/LyricsScreenSettings.tsx',
])

/** The colours a user can give a bucket. */
const BUCKET_COLOR_BLOCK = { file: 'src/components/member/BucketBoard.tsx', block: /const BUCKET_COLORS\b[\s\S]*?\n\]/ }

/** `var()` names defined outside `src/`: set by Tailwind or by a library. */
const EXTERNAL_VARS = new Set(['--spacing'])

// ─── Scanning ───────────────────────────────────────────────────────────────

const blank = (s: string) => s.replace(/[^\n]/g, ' ')

/** Comments replaced by spaces, so line numbers hold and `#302` in prose is not a colour. */
function blankComments(file: string, text: string): string {
	if (file.endsWith('.css'))
		return text.replace(/\/\*[\s\S]*?\*\//g, blank)
	if (file.endsWith('.astro'))
		return text.replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|(?<=^|\s)\/\/.*$/gm, blank)

	const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
	const comments: ts.CommentRange[] = []
	const jsxText: [number, number][] = []
	const walk = (node: ts.Node) => {
		if (node.kind === ts.SyntaxKind.JsxText) {
			jsxText.push([node.pos, node.end])
			return
		}
		comments.push(...ts.getLeadingCommentRanges(text, node.pos) ?? [], ...ts.getTrailingCommentRanges(text, node.end) ?? [])
		node.getChildren(source).forEach(walk)
	}
	walk(source)

	const chars = text.split('')
	for (const { pos, end } of comments) {
		// `<p>// not a comment</p>`: what looks like one inside JSX text is text.
		if (jsxText.some(([from, to]) => pos >= from && pos < to))
			continue
		for (let i = pos; i < end; i++) {
			if (chars[i] !== '\n')
				chars[i] = ' '
		}
	}
	return chars.join('')
}

const COLOR_PATTERNS = [
	/(?<![&\w])#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{3,4})(?![\w-])/gi,
	/\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(\s*-?[\d.]/gi,
	// `white` / `black` as a value of a colour property.
	/\b(?:color|background|border|fill|stroke|outline|box-?shadow|text-?shadow|stop-?color|caret-?color|accent-?color)[\w-]*\s*[:=](?:\s*\{)?(?:\s*["'])?[^\n"';<>{}]*?(?<![-\w.])(?:white|black)(?![-\w(])/gi,
	// Tailwind palette classes.
	/(?<![\w-])(?:text|bg|border|ring|fill|stroke|from|via|to|outline|decoration|divide|shadow)-(?:white|black|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3})(?![\w-])/g,
]

const SVG_PATTERN = /<svg(?![\w-])|%3Csvg/gi

const GLYPH_PATTERNS = [
	// Emoji and pictographs, less the five that are ordinary punctuation.
	/(?![©®™↔↕])\p{Extended_Pictographic}/gu,
	// Symbols used as icons that are not pictographs.
	/[‹›⇄⇅⇱⇲⊕⊞⋮⋯⌕▲▴▸▼▾◂♡♪♫✎✓✕⠿↻＋]/g,
	// `×` closing something (`3×4` and `1.5× faster` are text).
	/×(?=\s*["'<`])/g,
	// An arrow that is the whole label (`더 보기 →` and `A → B` are text).
	/(?<=["'>`]\s*)[←↑→↓](?=\s*["'<`])/g,
]

const FONT_SOURCE_PATTERN = /fonts\.(?:googleapis\.com|gstatic\.com|bunny\.net)|use\.typekit\.net|\.(?:woff2?|ttf|otf|eot)\b|@font-face|fontProviders\.\w+\(/gi

/** The value without its `var()` calls, fallbacks and nested calls included. */
function withoutVars(value: string): string {
	const rest = value.replace(/var\([^()]*\)/g, '')
	return rest === value ? value : withoutVars(rest)
}

/** True when a font value names a family itself, not only through `var()`. */
function namesFamily(value: string): boolean {
	return /\p{L}/u.test(withoutVars(value).replace(/!important|\b(?:inherit|initial|unset|revert)\b/g, ''))
}

function namesGenericFamily(value: string): boolean {
	return /\b(?:serif|sans-serif|monospace|system-ui|cursive)\b/.test(withoutVars(value))
}

/** `[pattern, does the captured value name a family?]` */
const FONT_FAMILY_PATTERNS: [RegExp, (value: string) => boolean][] = [
	// CSS declarations and custom font properties.
	[/(?<![\w.])(?:font-family|--font[\w-]*)\s*:([^\n;{}]*)/g, namesFamily],
	// Style objects and attributes: only a quoted string is a literal.
	[/\bfontFamily\s*[:=](?:\s*\{)?\s*(?:"([^\n"]*)"|'([^\n']*)'|`([^\n`]*)`)/g, namesFamily],
	// The `font` shorthand and canvas `ctx.font`.
	[/(?:(?<![-\w.])font\s*:|\.font\s*=)([^\n;{}]*)/g, namesGenericFamily],
]

// A name completed at run time (`var(--accent-${key})`) is skipped.
const VAR_USE = /var\(\s*(--[\w-]+)(?![\w-]|\$\{)/g
const VAR_DEFINITIONS = [
	// `--x:`, `'--x':`, `['--x' as string]:`
	/(?<![\w-])(--\w[\w-]*)(?=(?:["'`](?:\s+as\s+\w+)?\]?)?\s*:)/g,
	/setProperty\(\s*["'`](--[\w-]+)/g,
	/cssVariable:\s*["'`](--[\w-]+)/g,
]

function isScanned(file: string): boolean {
	return /\.(?:astro|css|js|mjs|ts|tsx)$/.test(file) && !/\.(?:test|spec)\.|\.gen\.ts$|\.d\.ts$|^src\/test\//.test(file)
}

function scan(sources: Sources): Hit[] {
	const clean = Object.entries(sources)
		.filter(([file]) => isScanned(file))
		.map(([file, text]) => [file, blankComments(file, text)] as const)

	// The design folder defines names but its literals are not counted.
	const defined = new Set(clean.flatMap(([, text]) =>
		VAR_DEFINITIONS.flatMap(pattern => [...text.matchAll(pattern)].map(m => m[1]))))

	const hits: Hit[] = []
	for (const [file, text] of clean) {
		if (file.startsWith('src/design/'))
			continue
		const lines = text.split('\n')
		const add = (rule: Rule, index: number, match: string) => {
			const line = text.slice(0, index).split('\n').length
			hits.push({ rule, file, line, text: `${match.trim()}  |  ${lines[line - 1].trim().slice(0, 100)}` })
		}
		const count = (rule: Rule, patterns: RegExp[]) => {
			for (const pattern of patterns) {
				for (const m of text.matchAll(pattern))
					add(rule, m.index, m[0])
			}
		}

		if (!PALETTE_FILES.has(file)) {
			const painted = file === BUCKET_COLOR_BLOCK.file ? text.replace(BUCKET_COLOR_BLOCK.block, blank) : text
			for (const pattern of COLOR_PATTERNS) {
				for (const m of painted.matchAll(pattern)) {
					if (!BRAND_COLORS.has(m[0].toLowerCase()))
						add('colorLiteral', m.index, m[0])
				}
			}
		}

		count('inlineSvg', [SVG_PATTERN])
		count('glyph', GLYPH_PATTERNS)

		if (!PICKER_FONT_FILES.has(file)) {
			count('fontSource', [FONT_SOURCE_PATTERN])
			for (const [pattern, isLiteral] of FONT_FAMILY_PATTERNS) {
				for (const m of text.matchAll(pattern)) {
					if (isLiteral(m.slice(1).find(group => group !== undefined) ?? ''))
						add('fontFamily', m.index, m[0])
				}
			}
		}

		for (const m of text.matchAll(VAR_USE)) {
			if (!defined.has(m[1]) && !EXTERNAL_VARS.has(m[1]))
				add('undefinedVar', m.index, m[1])
		}
	}
	return hits
}

function totals(hits: Hit[]): Record<Rule, number> {
	const out = Object.fromEntries(RULES.map(rule => [rule, 0])) as Record<Rule, number>
	for (const hit of hits)
		out[hit.rule]++
	return out
}

function repoSources(): Sources {
	const files = readdirSync('src', { recursive: true, encoding: 'utf8' })
		.map(f => join('src', f).split('\\').join('/'))
		.concat('astro.config.ts')
		.filter(isScanned)
		.sort()
	return Object.fromEntries(files.map(f => [f, readFileSync(f, 'utf8')]))
}

// ─── Tests ──────────────────────────────────────────────────────────────────

describe('design guard', () => {
	it('matches baseline.json — no new literal, and removals lower the baseline', () => {
		const hits = scan(repoSources())
		if (process.env.DESIGN_GUARD_LIST)
			process.stdout.write(hits.map(h => `${h.rule}\t${h.file}:${h.line}\t${h.text}\n`).join(''))
		const baseline: unknown = JSON.parse(readFileSync('src/design/baseline.json', 'utf8'))
		expect(totals(hits), 'Above the baseline: use src/design/ instead (see its README.md). Below it: lower src/design/baseline.json.').toEqual(baseline)
	}, 30_000)

	const count = (file: string, text: string) => totals(scan({ [file]: text }))
	const none = totals([])

	it('counts colour literals', () => {
		const css = 'a { color: #fff; border: 1px solid white; background: rgba(0,0,0,.2); outline-color: oklch(0.5 0.1 20) }'
		expect(count('src/a.css', css).colorLiteral).toBe(4)
		expect(count('src/a.tsx', 'const a = <p className="bg-gray-100 text-black" style={{ color: \'#c0392b\' }} />').colorLiteral).toBe(3)
		expect(count('src/a.css', 'a { white-space: nowrap; color: var(--x); background: color-mix(in srgb, var(--x) 20%, transparent) } :root { --x: none }')).toEqual(none)
	})

	it('counts inline svg, control glyphs and emoji', () => {
		expect(count('src/a.astro', '<svg viewBox="0 0 1 1"></svg>').inlineSvg).toBe(1)
		expect(count('src/a.tsx', 'const a = <><button>✕</button><button>×</button><button>←</button><b>▶ 재생 🎤</b></>').glyph).toBe(5)
		expect(count('src/a.tsx', 'const a = <p>더 보기 → A ↔ B, 3×4 — © 2026</p>')).toEqual(none)
	})

	it('counts literal font families and font sources', () => {
		const css = '@font-face { font-family: \'X\'; src: url(a.woff2) } :root { --font-x: Nunito, sans-serif } a { font: 600 14px sans-serif }'
		expect(count('src/a.css', css)).toMatchObject({ fontFamily: 3, fontSource: 2 })
		expect(count('src/a.tsx', 'const a = <p style={{ fontFamily: \'Georgia\' }} />').fontFamily).toBe(1)
		expect(count('src/a.astro', '<link href="https://fonts.googleapis.com/css2?family=X" />').fontSource).toBe(1)
		const fine = ':root { --font-mono: var(--font-src); --font-src: inherit } a { font: inherit; font-family: var(--font-mono, monospace) } b { font-family: var(--font-src,) var(--font-mono, var(--font-src)) }'
		expect(count('src/a.css', fine)).toEqual(none)
	})

	it('counts var() names that nothing defines', () => {
		// eslint-disable-next-line no-template-curly-in-string -- source text under test
		const tsx = 'el.style.setProperty(\'--c\', x); const a = <p style={{ [\'--b\' as string]: 1, width: \'var(--b)\', height: \'var(--c)\', top: `var(--accent-${k})` }} />'
		expect(count('src/a.tsx', tsx).undefinedVar).toBe(0)
		expect(count('src/a.css', 'a { color: var(--nope, inherit) }').undefinedVar).toBe(1)
		expect(totals(scan({ 'src/design/tokens.css': ':root { --ink: #000 }', 'src/a.css': 'a { color: var(--ink) }' }))).toEqual(none)
	})

	it('ignores comments, but not text that only looks like one', () => {
		const tsx = '// front #302 ✕\nconst a = <div>{/* #fff */}{x /* ▶ */}</div> // <svg>\n'
		expect(count('src/a.tsx', tsx)).toEqual(none)
		expect(count('src/a.astro', '<!-- #fff -->\n<style>/* <svg> */</style>')).toEqual(none)
		expect(count('src/a.tsx', 'const a = <p>// ✕</p>; const u = \'https://x\'; const c = \'#fff\'')).toMatchObject({ glyph: 1, colorLiteral: 1 })
	})

	it('honours the exceptions', () => {
		expect(count('src/styles/lyricsViewer.css', 'a { color: #fff }')).toEqual(none)
		expect(count('src/a.tsx', 'const google = \'#4285F4\'')).toEqual(none)
		expect(count(BUCKET_COLOR_BLOCK.file, 'const BUCKET_COLORS = [\n  { color: \'#c8332b\' },\n]\nconst other = \'#000\'').colorLiteral).toBe(1)
		expect(count('src/components/member/lyrics/lyricFont.ts', 'const u = \'https://fonts.googleapis.com/css2\'')).toEqual(none)
		expect(count('src/design/colors.ts', 'export const ink = \'#141312\'')).toEqual(none)
	})
})
