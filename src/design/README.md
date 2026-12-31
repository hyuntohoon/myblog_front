# Design folder

Icons, colours and fonts belong here and nowhere else. `designGuard.test.ts`
counts what is still outside; `baseline.json` holds the total per rule, and the
totals only go down.

Plan: `docs/rfcs/FEAT-playback-player-redesign.md` in the workspace repo. The
folder starts with the guard only; tokens, fonts and icons move in with the next
steps.

## Rules

| Rule | Counted outside `src/design/` | Instead |
|---|---|---|
| `colorLiteral` | hex, `rgb()`, `hsl()`, `oklch()` and the like with a number in them; `white` / `black` as a colour value; Tailwind palette classes (`text-blue-600`) | a `var(--color-…)` token (today in `src/styles/global.css`) |
| `inlineSvg` | `<svg>` | an icon in this folder |
| `glyph` | emoji; symbols used as icons (`✕ ＋ ⋯ ▸ ★`); `×` or an arrow that ends or is the whole label | an icon in this folder |
| `fontFamily` | a family named in `font-family`, `fontFamily`, `font` or a `--font-…` property | `var(--font-…)` |
| `fontSource` | font service URLs, font files, `@font-face`, `fontProviders` | declare the face in this folder |
| `undefinedVar` | `var()` of a name nothing in `src/` defines | define the token |

Scanned: `.ts`, `.tsx`, `.js`, `.mjs`, `.astro` and `.css` under `src/`, plus
`astro.config.ts`. Not scanned: tests, `src/test/`, generated and `.d.ts` files,
and comments.

## Working with the guard

- **A total went up.** Use a token or an icon from this folder. To find the new
  hit, run `pnpm test designGuard` with `DESIGN_GUARD_LIST=1` set, here and on
  `main`, and compare.
- **A total went down.** Lower the number in `baseline.json` in the same change.
  The test fails until you do.
- **Never raise a number.** CI compares `baseline.json` with the base branch and
  fails the pull request.
- Totals are per rule, so moving code between files does not fail.

## Exceptions

Listed at the top of `designGuard.test.ts`. Changing that list needs review.

| Exception | What it covers |
|---|---|
| Brand colours | Google, Spotify and Kakao values. Their marks still count as `<svg>`; a new mark goes in this folder. |
| Palettes | colours in the lyric viewer, lyric sheet and pocket style sheets |
| Picker fonts | font rules in the lyric font picker files |
| User bucket colours | the `BUCKET_COLORS` list |
| `var()` names set outside `src/` | Tailwind's `--spacing` |
| Third-party widgets | their own style sheets ship in `node_modules`, which is not scanned |
| Standalone images | SVG, PNG and ICO files are not scanned |

## What it does not catch

Review covers these.

- Swapping one literal for another, or removing one and adding another.
- Edits to the guard, its exceptions or the CI step.
- Named colours other than `white` and `black`.
- A symbol written as an escape or HTML entity (`\u2715`, `&times;`).
- An arrow or `×` inside a sentence.
- A `var()` name defined somewhere, but not where it is used.
