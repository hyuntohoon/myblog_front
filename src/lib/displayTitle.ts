// Display-only title helpers. Never feed the result to matching, keys or the API.

/**
 * Does the title already credit its guests, as in "KC2 (Feat. JMIN)" or
 * "Song feat. X"? A bare "ft." counts only inside brackets, so a title like
 * "Live in Ft. Worth" does not match, and neither does "Left Feet".
 */
export function creditsGuests(title: string): boolean {
	return /[([]\s*(?:(?:feat|ft)\.|featuring\s)|\sfeat\.\s/i.test(title)
}

/** Drops the store's trailing " - Single" / " - EP" when a tag beside it says the same. */
export function withoutReleaseSuffix(title: string, releaseType: string | null | undefined): string {
	if (releaseType !== 'single' && releaseType !== 'ep')
		return title
	const suffix = releaseType === 'single' ? / - Single$/i : / - EP$/i
	return title.replace(suffix, '').trim() || title
}
