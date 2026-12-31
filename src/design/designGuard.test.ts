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

/**
 * Raise this, and `rules` in baseline.json, when a change to the guard changes
 * what a rule counts: CI then accepts the new totals instead of comparing them.
 */
const RULES_VERSION = 1

const RULES = ['colorLiteral', 'inlineSvg', 'glyph', 'fontFamily', 'fontSource', 'undefinedVar'] as const
type Rule = (typeof RULES)[number]
type Totals = Record<Rule, number>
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

/** `var()` names set outside `src/`, by Tailwind. `--tw-*` is skipped too. */
const EXTERNAL_VARS = new Set(['--spacing'])

// ─── Scanning ───────────────────────────────────────────────────────────────

const blank = (s: string) => s.replace(/[^\n]/g, ' ')

interface Source {
	/** Comments replaced by spaces, so line numbers hold and `#302` in prose is not a colour. */
	text: string
	/** Where JSX text sits: `<p>Top #100</p>` is not a colour. */
	jsxText: [number, number][]
}

function readSource(file: string, raw: string): Source {
	if (file.endsWith('.css'))
		return { text: raw.replace(/\/\*[\s\S]*?\*\//g, blank), jsxText: [] }
	if (file.endsWith('.astro')) {
		const text = raw
			// `//` is a comment only in frontmatter and scripts; in markup it is text.
			.replace(/^---[\s\S]+?^---|<script\b[\s\S]*?<\/script>/gm, block => block.replace(/(?<=^|\s)\/\/.*$/gm, blank))
			// `image/*` and `"./*.md"` do not open a comment.
			.replace(/(?<![\w./*"'`])\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/g, blank)
		return { text, jsxText: [] }
	}

	const source = ts.createSourceFile(file, raw, ts.ScriptTarget.Latest, true)
	const comments: ts.CommentRange[] = []
	const jsxText: [number, number][] = []
	const walk = (node: ts.Node) => {
		if (node.kind === ts.SyntaxKind.JsxText) {
			jsxText.push([node.pos, node.end])
			return
		}
		comments.push(...ts.getLeadingCommentRanges(raw, node.pos) ?? [], ...ts.getTrailingCommentRanges(raw, node.end) ?? [])
		node.getChildren(source).forEach(walk)
	}
	walk(source)

	const chars = raw.split('')
	for (const { pos, end } of comments) {
		// `<p>// not a comment</p>`: what looks like one inside JSX text is text.
		if (jsxText.some(([from, to]) => pos >= from && pos < to))
			continue
		for (let i = pos; i < end; i++) {
			if (chars[i] !== '\n')
				chars[i] = ' '
		}
	}
	return { text: chars.join(''), jsxText }
}

const COLOR_PATTERNS = [
	// Not `&#123;`, `this.#add` or `#add()`.
	/(?<![&\w.])#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{3,4})(?![\w(-])/gi,
	/\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(\s*-?[\d.]/gi,
	// `white` / `black` as a value of a colour or custom property.
	/(?:\b(?:color|background|border|fill|stroke|outline|box-?shadow|text-?shadow|stop-?color|caret-?color|accent-?color)[\w-]*|(?<![\w-])--\w[\w-]*)\s*[:=](?:\s*\{)?(?:\s*["'])?[^\n"';<>{}]*?(?<![-\w.])(?:white|black)(?![-\w(])/gi,
	// Tailwind palette classes.
	/(?<![\w-])(?:text|bg|border(?:-[trblxyse])?|ring(?:-offset)?|fill|stroke|from|via|to|outline|decoration|divide|shadow|placeholder|caret|accent)-(?:white|black|\[(?:white|black)\]|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3})(?![\w-])/g,
]

const SVG_PATTERN = /<svg(?![\w-])|%3Csvg/gi

const GLYPH_PATTERNS = [
	// Emoji, the symbol and dingbat blocks (★ ✕ ✓), and other symbols used as
	// icons. Not `Extended_Pictographic`: Unicode 17 took ★ out of it, so the
	// totals depended on which Node ran the test.
	// eslint-disable-next-line regexp/no-dupe-characters-character-class -- the whole block, whatever `Emoji` holds
	/(?![#*\d©®‼⁉™↔↕])[\p{Emoji}\u2600-\u27BF‹›⇄⇅⇱⇲⊕⊞⋮⋯⌕■□▲△▴▸▼▽▾◂○●⟳⠿↻＋]/gu,
	// `×` closing something; after a number it multiplies.
	/(?<![\d}]\s*)×(?=\s*["'<`])/g,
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

/** The `font` shorthand: a generic family, or a name after the size. */
function shorthandNamesFamily(value: string): boolean {
	const rest = withoutVars(value)
	return /\b(?:serif|sans-serif|monospace|system-ui|cursive)\b/.test(rest) ||
		/[\d}](?:px|pt|r?em|%)(?:\/[\d.]+[a-z%]*)?\s+["']?\p{L}/u.test(rest)
}

/** `[pattern, does the captured value name a family?]` */
const FONT_FAMILY_PATTERNS: [RegExp, (value: string) => boolean][] = [
	// CSS declarations and custom font properties, on one line or several. The
	// value ends with the declaration, or with the attribute that holds it.
	[/(?<![\w.])(?:font-family|--font(?!-(?:size|weight|style|stretch|feature|variation|smoothing))[\w-]*)\s*:((?:"[^\n"<>=;{}]*"|'[^\n'<>=;{}]*'|[^"'`<>=;{}])*)/g, namesFamily],
	// Style objects and attributes: only a quoted string is a literal.
	[/(?:\bfontFamily|["']--font(?!-(?:size|weight|style))[\w-]*["'](?:\s+as\s[^\]:\n]*\]|\])?)\s*[:=](?:\s*\{)?\s*(?:"([^\n"]*)"|'([^\n']*)'|`([^\n`]*)`)/g, namesFamily],
	// The `font` shorthand and canvas `ctx.font`: one quoted string, or a CSS value.
	[/(?:(?<![-\w.])font\s*:|\.font\s*=)\s*(?:"([^\n"]*)"|'([^\n']*)'|`([^\n`]*)`|((?:"[^\n"<>=;{}]*"|'[^\n'<>=;{}]*'|[^"'`<>=;{}])*))/g, shorthandNamesFamily],
]

// A name completed at run time (`var(--accent-${key})`) is skipped.
const VAR_USE = /var\(\s*(--[\w-]+)(?![\w-]|\$\{)/g
const VAR_DEFINITIONS = [
	/(?<![\w-])(--\w[\w-]*)\s*:/g,
	// A quoted name: a style key, `setProperty`, `cssVariable`, a constant.
	/["'`](--\w[\w-]*)["'`]/g,
	/@property\s+(--[\w-]+)/g,
]

function definedNames(text: string): string[] {
	// Astro's `define:vars={{ accent }}` makes `--accent`.
	const fromAstro = [...text.matchAll(/define:vars=\{\{([^{}]*)\}\}/g)]
		.flatMap(m => m[1].split(','))
		.map(entry => `--${entry.split(':')[0].replace(/["'\s]/g, '')}`)
	return [...VAR_DEFINITIONS.flatMap(pattern => [...text.matchAll(pattern)].map(m => m[1])), ...fromAstro]
}

function isScanned(file: string): boolean {
	return /\.(?:astro|css|js|mjs|ts|tsx)$/.test(file) && !/\.(?:test|spec)\.|\.gen\.ts$|\.d\.ts$|^src\/test\//.test(file)
}

function scan(sources: Sources): Hit[] {
	const read = Object.entries(sources)
		.filter(([file]) => isScanned(file))
		.map(([file, raw]) => ({ file, ...readSource(file, raw) }))

	// The design folder defines names but its literals are not counted.
	const defined = new Set(read.flatMap(({ text }) => definedNames(text)))

	const hits: Hit[] = []
	for (const { file, text, jsxText } of read) {
		if (file.startsWith('src/design/'))
			continue
		const lines = text.split('\n')
		const add = (rule: Rule, index: number, match: string) => {
			const line = text.slice(0, index).split('\n').length
			hits.push({ rule, file, line, text: `${match.trim().replace(/\s+/g, ' ')}  |  ${lines[line - 1].trim().slice(0, 100)}` })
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
					const isText = jsxText.some(([from, to]) => m.index >= from && m.index < to)
					// `url(#fade)` and `href="#feed"` point at an id.
					const isLink = /(?:url\(|href=\{?)["']?$/.test(painted.slice(Math.max(0, m.index - 8), m.index))
					// `#feed { … }` in a style sheet is a selector.
					const isSelector = file.endsWith('.css') && m[0].startsWith('#') && /^#[\w-][^;{}]*\{/.test(painted.slice(m.index))
					if (!isText && !isLink && !isSelector && !BRAND_COLORS.has(m[0].toLowerCase()))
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
			if (!defined.has(m[1]) && !EXTERNAL_VARS.has(m[1]) && !m[1].startsWith('--tw-'))
				add('undefinedVar', m.index, m[1])
		}
	}
	return hits
}

function totals(hits: Hit[]): Totals {
	const out = Object.fromEntries(RULES.map(rule => [rule, 0])) as Totals
	for (const hit of hits)
		out[hit.rule]++
	return out
}

/**
 * What the totals must equal the baseline as. On `main` a total below it is let
 * through: two pull requests that each lowered the same number by one merge
 * without a conflict, and that must not stop the deploy. The next pull request
 * has to lower the number.
 */
function compared(counted: Totals, baseline: Totals, onMain: boolean): Totals {
	if (!onMain)
		return counted
	return Object.fromEntries(RULES.map(rule => [rule, Math.max(counted[rule], baseline[rule])])) as Totals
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
		const { rules, ...baseline } = JSON.parse(readFileSync('src/design/baseline.json', 'utf8')) as Totals & { rules: number }
		expect(rules, '`rules` in baseline.json must equal RULES_VERSION').toBe(RULES_VERSION)
		const onMain = ['push', 'workflow_dispatch'].includes(process.env.GITHUB_EVENT_NAME ?? '')
		// Not a ratchet: no baseline makes room for an undefined name.
		expect(hits.filter(h => h.rule === 'undefinedVar'), '`var()` of a name nothing defines: add it to src/design/tokens.css.').toEqual([])
		expect(compared(totals(hits), baseline, onMain), 'Above the baseline: use src/design/ instead (see its README.md). Below it: lower src/design/baseline.json.').toEqual(baseline)
	}, 30_000)

	const count = (file: string, text: string) => totals(scan({ [file]: text }))
	const none = totals([])

	it('counts colour literals', () => {
		const css = 'a { color: #fff; border: 1px solid white; background: rgba(0,0,0,.2); outline-color: oklch(0.5 0.1 20); --surface: black }'
		expect(count('src/a.css', css).colorLiteral).toBe(5)
		expect(count('src/a.tsx', 'const a = <p className="bg-gray-100 text-black border-b-gray-200 bg-[white]" style={{ color: \'#c0392b\' }} />').colorLiteral).toBe(5)
		expect(count('src/a.css', 'a { white-space: nowrap; color: var(--x); background: color-mix(in srgb, var(--x) 20%, transparent) } :root { --x: none }')).toEqual(none)
	})

	it('does not take ids, anchors or numbered text for colours', () => {
		expect(count('src/a.tsx', 'const a = <><a href="#feed">Top #100</a><path fill="url(#fade)" /></>; class A { #add() { this.#add() } }')).toEqual(none)
		expect(count('src/a.css', '#feed:hover,\n.b { display: none }')).toEqual(none)
	})

	it('counts inline svg, control glyphs and emoji', () => {
		expect(count('src/a.astro', '<svg viewBox="0 0 1 1"></svg>').inlineSvg).toBe(1)
		expect(count('src/a.tsx', 'const a = <><button>✕</button><button>×</button><button>←</button><b>▶ ★ ♡ ⏸ 🎤</b></>').glyph).toBe(8)
		// eslint-disable-next-line no-template-curly-in-string -- source text under test
		expect(count('src/a.tsx', 'const a = <p>더 보기 → A ↔ B, 3×4 — © 2026</p>; const rate = `${n}×`; const half = \'1.5×\'')).toEqual(none)
	})

	it('counts literal font families and font sources', () => {
		const css = '@font-face { font-family: \'X\'; src: url(a.woff2) } :root { --font-x:\n\t"Inter", serif } a { font: 600 14px sans-serif } b { font: 14px Georgia } i { font-family:\n\t"Georgia",\n\tserif; }'
		expect(count('src/a.css', css)).toMatchObject({ fontFamily: 5, fontSource: 2 })
		// eslint-disable-next-line no-template-curly-in-string -- source text under test
		expect(count('src/a.tsx', 'const a = <p style={{ fontFamily: \'Georgia\', [\'--font-y\' as string]: \'Inter\' }} />; ctx.font = `${size}px Georgia`').fontFamily).toBe(3)
		expect(count('src/a.astro', '<link href="https://fonts.googleapis.com/css2?family=X" />').fontSource).toBe(1)
		const fine = ':root { --font-mono: var(--font-src); --font-src: inherit; --font-size-lg: 1.2rem; --font-weight-b: bold } a { font: inherit; font-family: var(--font-mono, monospace) } b { font-family: var(--font-src,) var(--font-mono, var(--font-src)) } i { font: 600 14px var(--font-mono) }'
		expect(count('src/a.css', fine)).toEqual(none)
		const markup = '<p style="font-family: var(--font-src)" class="a">text</p><style>:root { --font-src: inherit }</style>'
		expect(count('src/a.astro', markup)).toEqual(none)
		expect(count('src/a.tsx', 'const a = <p style={{ font: \'inherit\', border: \'1px solid var(--x)\', [\'--x\' as string]: 1 }} />')).toEqual(none)
	})

	it('counts var() names that nothing defines', () => {
		expect(count('src/a.css', 'a { color: var(--nope, inherit) }').undefinedVar).toBe(1)
		expect(totals(scan({ 'src/design/tokens.css': ':root { --ink: #000 }', 'src/a.css': 'a { color: var(--ink) }' }))).toEqual(none)
		// eslint-disable-next-line no-template-curly-in-string -- source text under test
		const tsx = 'const H = \'--h\'; el.style.setProperty(\'--c\', x); const a = <p style={{ [\'--b\' as keyof React.CSSProperties]: 1, width: \'var(--b)\', height: \'var(--c)\', left: \'var(--h)\', color: \'var(--tw-ring)\', top: `var(--accent-${k})` }} />'
		expect(count('src/a.tsx', tsx)).toEqual(none)
		expect(count('src/a.astro', '<style define:vars={{ accent }}>a { color: var(--accent) }</style>')).toEqual(none)
		expect(count('src/a.css', '@property --ang { syntax: "<angle>" } a { rotate: var(--ang) }')).toEqual(none)
	})

	it('ignores comments, but not text that only looks like one', () => {
		const tsx = '// front #302 ✕\nconst a = <div>{/* #fff */}{x /* ▶ */}</div> // <svg>\n'
		expect(count('src/a.tsx', tsx)).toEqual(none)
		expect(count('src/a.astro', '---\nconst a = 1 // #fff\n---\n<!-- #fff -->\n<style>/* <svg> */</style>')).toEqual(none)
		expect(count('src/a.tsx', 'const a = <p>// ✕</p>; const u = \'https://x\'; const c = \'#fff\'')).toMatchObject({ glyph: 1, colorLiteral: 1 })
		const markup = '<input accept="image/*" />\n<p>x // <svg></svg></p>\n<style>/* c */</style>'
		expect(count('src/a.astro', markup).inlineSvg).toBe(1)
	})

	it('honours the exceptions', () => {
		expect(count('src/styles/lyricsViewer.css', 'a { color: #fff }')).toEqual(none)
		expect(count('src/a.tsx', 'const google = \'#4285F4\'')).toEqual(none)
		expect(count(BUCKET_COLOR_BLOCK.file, 'const BUCKET_COLORS = [\n  { color: \'#c8332b\' },\n]\nconst other = \'#000\'').colorLiteral).toBe(1)
		expect(count('src/components/member/lyrics/lyricFont.ts', 'const u = \'https://fonts.googleapis.com/css2\'')).toEqual(none)
		expect(count('src/design/colors.ts', 'export const ink = \'#141312\'')).toEqual(none)
	})

	it('lets only a main run fall below the baseline, and never rise above it', () => {
		const baseline = { ...none, glyph: 5 }
		expect(compared({ ...none, glyph: 4 }, baseline, true)).toEqual(baseline)
		expect(compared({ ...none, glyph: 4 }, baseline, false)).not.toEqual(baseline)
		expect(compared({ ...none, glyph: 6 }, baseline, true)).not.toEqual(baseline)
	})
})
