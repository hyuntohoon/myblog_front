/** 399610 → "39만 9,610", 1200000 → "120만". Under 10,000 it is a plain number with commas. */
export function koreanCount(n: number): string {
	const parts: string[] = []
	const eok = Math.floor(n / 100_000_000)
	const man = Math.floor(n / 10_000) % 10_000
	const rest = n % 10_000
	if (eok > 0)
		parts.push(`${eok.toLocaleString('en-US')}억`)
	if (man > 0)
		parts.push(`${man.toLocaleString('en-US')}만`)
	if (rest > 0 || parts.length === 0)
		parts.push(rest.toLocaleString('en-US'))
	return parts.join(' ')
}
