/**
 * The footer's accent choices. `hex` is what `atmb-accent` holds in
 * localStorage, for old and new visitors alike; it identifies the choice and is
 * no longer painted as is. The colour comes from `--accent-<key>` in global.css,
 * which has a light and a dark value, so a choice follows the theme.
 */
export const ACCENTS = [
	{ key: 'red', hex: '#c8332b', label: '레드' },
	{ key: 'blue', hex: '#1f3fa8', label: '블루' },
	{ key: 'green', hex: '#1f7a4a', label: '그린' },
	{ key: 'purple', hex: '#8a5cf0', label: '퍼플' },
] as const

/** Stored hex → CSS value. Handed to the inline (pre-paint) script, which cannot import. */
export const ACCENT_VALUES: Record<string, string> = Object.fromEntries(
	ACCENTS.map(a => [a.hex, `var(--accent-${a.key})`]),
)

/** What to set `--color-accent` to for a stored choice; an unknown value passes through. */
export function accentValue(stored: string): string {
	return ACCENT_VALUES[stored] ?? stored
}
