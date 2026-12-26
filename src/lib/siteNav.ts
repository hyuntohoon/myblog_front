/**
 * Site nav lists shared by the header and footer (FEAT-public-surfaces-before-first-review Step 1).
 *
 * Reviews, Best New Music and Canon are built from 평론 (the `blog` collection),
 * so with 0 평론 they lead a logged-out visitor to three empty pages. Those links
 * carry `reviewBuilt` and are dropped while the build has 0 평론; the routes stay
 * reachable by URL. Publishing the first 평론 commits an `.mdx` to this repo, so
 * the deploy that ships it also brings the links back — no flag to flip.
 */

export interface NavLink {
  title: string
  url: string
  reviewBuilt?: boolean
}

export interface FooterLink {
  label: string
  href: string
  reviewBuilt?: boolean
}

export const HEADER_NAV: NavLink[] = [
  { title: '평론', url: '/reviews', reviewBuilt: true },
  // The public genre map (FEAT-genre-system) — a real route, not a filter.
  { title: '장르', url: '/genres' },
  // The public release calendar (FEAT-release-calendar Step 7) — client-fetched, so
  // never empty at build time. Audit #16: it had no nav entry. /radar stays reachable
  // from inside /releases and the home for-you card; /search from the header field.
  { title: '발매', url: '/releases' },
  // Best New Music is a filter on the reviews index (?bnm=1), not a route.
  { title: 'Best New Music', url: '/reviews?bnm=1', reviewBuilt: true },
  // The ≥4.0★ canon hall (FEAT-home-redesign) — a real route, computed from reviews.
  { title: '명반', url: '/canon', reviewBuilt: true },
  // The owner's public review buckets (FEAT-public-bucket-multiuser A4) — read-only.
  { title: '컬렉션', url: '/collection' },
]

export const FOOTER_BROWSE: FooterLink[] = [
  { label: '평론', href: '/reviews', reviewBuilt: true },
  { label: '장르', href: '/genres' },
  { label: '발매', href: '/releases' },
  { label: '명반', href: '/canon', reviewBuilt: true },
  { label: '컬렉션', href: '/collection' },
]

/** Drop 평론-built links while there are 0 평론; otherwise return the list unchanged. */
export function visibleLinks<T extends { reviewBuilt?: boolean }>(links: T[], reviewCount: number): T[] {
  return reviewCount > 0 ? links : links.filter(l => !l.reviewBuilt)
}
