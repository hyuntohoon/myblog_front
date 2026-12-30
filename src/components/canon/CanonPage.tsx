/**
 * Canon (명반 전당) page island — FEAT-home-redesign, Work G (new route /canon).
 *
 * The canon set is computed at BUILD time (canon.astro): albums the author rated
 * ★4.0+ (0–5 scale), passed in already date-desc. This module re-sorts them by
 * album title (alphabetical) so the grid reads as a hall, NOT a ranking — there
 * are NO numbers, NO ranking order, NO numeric score (stars only, owner decision
 * 2026-06-14). When the canon is empty (current reality: 0 posts) a graceful
 * dashed empty state stands in.
 */
import type { ReviewCard } from '@lib/reviews'
import { Stars } from '@components/home/ui'
import { CoverImage } from '@components/shared/CoverImage'
import { openAlbum, reviewHref } from '@lib/entityLinks'

const THRESHOLD = 4.0
// A canon card is a published review (a document), not an album tile, so it
// stays off AlbumCard (ARCH-album-card-contract §12) and only its cover uses
// the shared primitive (front audit S2), like ArtistHub's review cards.
const SQUARE_COVER = { width: '100%', aspectRatio: '1 / 1', borderRadius: 4 } as const
const SQUARE_COVER_PH = { fontSize: 'clamp(20px, 4vw, 40px)' } as const

function CanonCard({ item }: { item: ReviewCard }) {
	const albumId = item.albumIds[0]
	return (
		<div className="canon-card" style={{ display: 'block' }}>
			{/* ARCH-entity-interaction-v2 E7 — cover peeks the album overlay; the
			    rest of the card stays the review link. */}
			{albumId ?
				(
					<button
						type="button"
						className="canon-cover"
						style={{ display: 'block', width: '100%', padding: 0, border: 'none', background: 'none', cursor: 'pointer', textAlign: 'left' }}
						aria-label={`${item.album} 앨범 정보 보기`}
						onClick={() => openAlbum({ albumId, title: item.album, artist: item.artist || undefined, cover: item.cover, year: item.year })}
					>
						<CoverImage src={item.cover} label={item.album} style={SQUARE_COVER} placeholderStyle={SQUARE_COVER_PH} />
					</button>
				) :
				(
					<div className="canon-cover">
						<CoverImage src={item.cover} label={item.album} style={SQUARE_COVER} placeholderStyle={SQUARE_COVER_PH} />
					</div>
				)}
			<a href={reviewHref(item.slug)} style={{ display: 'block', marginTop: 13, minWidth: 0, textDecoration: 'none', color: 'inherit' }}>
				{item.artist && (
					<div className="sans" style={{ fontSize: 12.5, color: 'var(--color-subtle)', letterSpacing: '.01em', overflowWrap: 'anywhere' }}>{item.artist}</div>
				)}
				<h3 className="serif canon-title" style={{ fontSize: 19, fontWeight: 500, letterSpacing: '-.012em', lineHeight: 1.18, margin: '2px 0 0' }}>{item.album}</h3>
				<div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 9, flexWrap: 'wrap' }}>
					<Stars rating={item.rating} size={16} />
					<span className="meta" style={{ fontSize: 'var(--text-3xs)' }}>{[item.year, item.genres[0]].filter(Boolean).join(' · ')}</span>
				</div>
				{item.excerpt && <p className="serif italic canon-verdict">{item.excerpt}</p>}
			</a>
		</div>
	)
}

function CanonEmpty() {
	return (
		<div className="panel" style={{ padding: 'clamp(40px,7vw,72px) 28px', textAlign: 'center', background: 'var(--color-paper)', borderStyle: 'dashed', borderColor: 'var(--color-border)' }}>
			<div className="canon-empty-mark" aria-hidden="true">★</div>
			<h2 className="serif" style={{ fontSize: 24, fontWeight: 500, letterSpacing: '-.01em', marginTop: 18 }}>아직 없어요.</h2>
			<a href="/reviews" className="btn" style={{ marginTop: 22 }}>평론 둘러보기 →</a>
		</div>
	)
}

export default function CanonPage({ albums }: { albums: ReviewCard[] }) {
	// Alphabetical by album — a hall, not a leaderboard. No ranking numbers.
	const list = [...albums].sort((a, b) => a.album.localeCompare(b.album, 'ko'))
	return (
		<div className="rise">
			{/* Title block */}
			<div style={{ borderBottom: '2px solid var(--color-text)', paddingBottom: 'clamp(20px,3vw,30px)', marginBottom: 'clamp(30px,4vw,46px)' }}>
				<div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: 20, flexWrap: 'wrap' }}>
					<h1 className="serif" style={{ fontSize: 'clamp(54px,9vw,108px)', fontWeight: 500, letterSpacing: '-.03em', lineHeight: 0.9, margin: 0, whiteSpace: 'nowrap' }}>명반</h1>
					<p className="serif italic" style={{ fontSize: 'clamp(15px,1.7vw,20px)', color: 'var(--color-subtle)', maxWidth: 360, lineHeight: 1.55, margin: '0 0 6px', textWrap: 'pretty' }}>
						★
						{THRESHOLD.toFixed(1)}
						{' '}
						이상 준 앨범
					</p>
				</div>
			</div>

			{/* Grid / empty state */}
			{list.length === 0 ?
				<CanonEmpty /> :
				(
					<>
						<div style={{ display: 'flex', alignItems: 'baseline', gap: 12, marginBottom: 22 }}>
							<span className="meta" style={{ flexShrink: 0, whiteSpace: 'nowrap' }}>
								{list.length}
								장의 명반
							</span>
							<span style={{ flex: 1, alignSelf: 'center', height: 1, background: 'var(--color-border)' }} />
						</div>
						<div className="canon-grid">
							{list.map(item => <CanonCard key={item.slug} item={item} />)}
						</div>
					</>
				)}
		</div>
	)
}
