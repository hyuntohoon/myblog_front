# Design folder

Icons, colours and fonts belong here and nowhere else. `designGuard.test.ts`
counts what is still outside; `baseline.json` holds the total per rule, and the
totals only go down.

Plan: `docs/rfcs/FEAT-playback-player-redesign.md` in the workspace repo. The
folder holds the guard, the tokens (`tokens.css`, which `styles/global.css`
imports) and `colors.ts`, the same values for meta tags, the manifest and canvas.
Icons move in with the next step.

## Fonts

| File | Holds |
|---|---|
| `fonts.ts` | where web fonts come from: Astro's font list, the Google Fonts URLs |
| `WebFonts.astro` | the `<head>` tags; `sansOnly` for `/mini/` |
| `fonts.css` | site faces and `--font-sans` / `--font-serif` / `--font-mono` |
| `fonts.pocket.css` | the Pocket tray's face, imported by `pocket.css` |
| `fonts.mini.css` | `/mini/`'s own faces and serif stack, imported by `miniPlayer.css` |

The last two are separate so that a page declares only what it did before.

## Rules

| Rule | Counted outside `src/design/` | Instead |
|---|---|---|
| `colorLiteral` | hex, `rgb()`, `hsl()`, `oklch()` and the like with a number in them; `white` / `black` as the value of a colour or custom property; Tailwind palette classes (`text-blue-600`) | a `var(--color-…)` token from `tokens.css`, or `colors.ts` where CSS cannot reach |
| `inlineSvg` | `<svg>` | an icon in this folder |
| `glyph` | emoji; symbols and dingbats (`★ ✕ ✓ ♡`); other symbols used as icons (`＋ ⋯ ▸ ●`); `×` at the end of a label, unless it follows a number; an arrow that is the whole label | an icon in this folder |
| `fontFamily` | a family named in `font-family`, `fontFamily`, the `font` shorthand or a `--font-…` property | `var(--font-…)` |
| `fontSource` | font service URLs, font files, `@font-face`, `fontProviders` | declare the face in this folder |
| `undefinedVar` | `var()` of a name nothing in `src/` defines | define the token; this total must be 0, whatever the baseline says |

Scanned: `.ts`, `.tsx`, `.js`, `.mjs`, `.astro` and `.css` under `src/`, plus
`astro.config.ts`. Not scanned: tests, `src/test/`, generated and `.d.ts` files,
and comments.

## Working with the guard

- **A total went up.** Use a token or an icon from this folder. To find the new
  hit, run `pnpm test designGuard` with `DESIGN_GUARD_LIST=1` set, here and on
  `main`, and compare.
- **A total went down.** Lower the number in `baseline.json` in the same change.
  A pull request fails until you do.
- **Two pull requests lowered the same number.** They can merge without a
  conflict and leave the baseline one too high. `main` still passes and deploys;
  the next pull request lowers the number.
- **Never raise a number.** CI compares `baseline.json` with the base branch and
  fails the pull request.
- **The guard itself changed what it counts** (a stricter rule, a new symbol).
  Raise `RULES_VERSION` in the test and `rules` in `baseline.json` by one, and
  set the new totals. CI then skips the comparison for that pull request. This
  is only for changes to the guard, and needs review.
- Totals are per rule, so moving code between files does not fail.

## Exceptions

Listed at the top of `designGuard.test.ts`. Changing that list needs review.

| Exception | What it covers |
|---|---|
| Brand colours | Google, Spotify and Kakao values. Their marks still count as `<svg>`; a new mark goes in this folder. |
| Palettes | colours in the lyric viewer, lyric sheet and pocket style sheets |
| Picker fonts | font rules in the lyric font picker files |
| User bucket colours | the `BUCKET_COLORS` list |
| `var()` names set outside `src/` | Tailwind's `--spacing` and `--tw-*` |
| Third-party widgets | their own style sheets ship in `node_modules`, which is not scanned |
| Standalone images | SVG, PNG and ICO files are not scanned |

## What it does not catch

Review covers these.

- Swapping one literal for another, or removing one and adding another.
- Edits to the guard, its exceptions or the CI step.
- Named colours other than `white` and `black`, and those two inside a ternary.
- A symbol written as an escape or HTML entity (`\u2715`, `&times;`), or one the
  list does not name.
- An arrow inside a label, or `×` inside a sentence.
- A `var()` name defined somewhere but not where it is used, or one that only
  appears as a quoted string.
