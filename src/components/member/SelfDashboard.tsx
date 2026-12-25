// /members/[handle] self-view dashboard — profile→member merge PR1+PR2 (OQ5
// Option 1). Hosts the unified self-dashboard tabs 개요 / 평론 / My Buckit / 분석 버킷 /
// 연동 on the member page when the AUTHED /api/me handle matches the page
// handle. MemberProfile gates the mount AND loads this module via React.lazy,
// so a logged-out visitor never downloads these dashboard chunks (privacy gate
// is the authed check; the lazy import is the bundle guard).
//
// 평론 data (PR2) is runtime-sourced, split by who the member is:
//   - owner (handle === OWNER_HANDLE): the blog 평론 live in the build-time
//     content collection → fetched from the prerendered /profile-reviews.json
//     as MemberReview[]. Fetched lazily
//     here — this module only mounts after the authed self check — so the
//     public bundle/waterfall doesn't grow.
//   - any other member: their 평가 rows (already fetched by MemberProfile via
//     GET /api/members/{handle}) are mapped to a minimal MemberReview shape.
//     Those rows have no MDX post behind them → slug stays '' and ReviewsTab /
//     AlbumDetail degrade their post-linked actions (보기 → album overlay; no
//     수정/삭제).
//
import type { DetailTarget, MemberReview } from '@lib/member'
import type { ReactNode } from 'react'
import type { MemberRating as PublicMemberReview } from '../album/reviews.api'
import type { LyricsOpenTarget, NpStyle } from './NowPlaying'
import type { LyricsSheetMeta } from './lyrics/LyricsSheet'
import { useEffect, useMemo, useRef, useState } from 'react'
import { OWNER_HANDLE } from '@lib/member'
import { replacePageUrl } from '@lib/pageHistory'
import { AlbumDetail } from './AlbumDetail'
import { BucketBoard } from './BucketBoard'
import { DENSITY_KEY, DENSITY_OPTS, NP_STYLE_KEY, NP_STYLE_OPTS, readPref, TabPanel } from './dashboardShared'
import { LyricsSheet } from './lyrics/LyricsSheet'
import { LyricsViewer } from './lyrics/LyricsViewer'
import { OverviewDash } from './OverviewDash'
import { reopenPlaybackLyrics } from './playback/playbackEntryActions'
import { ReviewsTab } from './ReviewsTab'
import { SpotifyIntegrationTab } from './SpotifyIntegrationTab'
import { StatsTab } from './StatsTab'
import '@styles/member.css'
import '@styles/research.css'

interface LiveLyrics { kind: 'live', trackId: string, progressMs: number | null, progressAtMs: number | null, durationMs: number | null, albumCoverUrl: string | null, track: string | null, artist: string | null, artists: Array<{ id: string, name: string }> }
interface StaticLyrics { kind: 'static', trackId: string, meta?: LyricsSheetMeta, fromViewer?: boolean }

// Stable empty list so downstream useMemo deps don't churn per render while
// the owner JSON (or the public profile feed) is still loading.
const NO_REVIEWS: MemberReview[] = []

/**
 * Map one public album-review row (GET /api/members/{handle}) to the minimal
 * MemberReview the dashboard consumers tolerate. No MDX post behind it →
 * slug '' + no postId, which the consumers treat as "review without a post
 * page" (ReviewsTab degrades 보기/수정/삭제; AlbumDetail's 발행 배너 shows the
 * rating but no 평론 보기 link).
 */
function toMemberReview(r: PublicMemberReview): MemberReview {
	return {
		slug: '',
		// FEAT-album-review-authoring Step 4 — this row is a 평가, and its readers
		// print the type verbatim. Stamping '앨범 리뷰' here is what put the word
		// 리뷰 on a member's own rating in the overview's 최근 평가 card.
		type: '평가',
		album: r.album_title,
		artist: r.artist_name ?? '',
		genre: '',
		year: null,
		rating: Number(r.rating),
		date: r.created_at,
		excerpt: r.comment ?? '',
		cover: r.album_cover_url ?? null,
		albumIds: [r.album_id],
	}
}

/**
 * `tab` is the active dashboard tab id (overview|reviews|bucket|stats|
 * integration) or null while a non-dashboard view (the public 평가 list) is
 * showing — panels stay mounted but hidden to preserve keep-alive
 * behavior. `handle` is the page handle MemberProfile already proved equal to
 * the authed getMe().handle; `publicReviews` is the member's public feed it
 * already fetched (undefined while loading).
 */
export default function SelfDashboard({ handle, publicReviews, tab, onSelectTab }: { handle: string, publicReviews?: PublicMemberReview[], tab: string | null, onSelectTab: (id: string) => void }) {
	// Tabs visited at least once — mounted lazily on first visit, then kept
	// mounted (hidden, not unmounted) so a re-visit never refetches.
	const [visited, setVisited] = useState<Set<string>>(() => new Set(tab ? [tab] : []))
	useEffect(() => {
		if (!tab)
			return
		setVisited((v) => {
			if (v.has(tab))
				return v
			const next = new Set(v)
			next.add(tab)
			return next
		})
	}, [tab])

	// PR2 — runtime 평론. Owner: fetch the prerendered JSON once (this module
	// mounts only after the authed self check, so the fetch is inherently
	// self-gated; the JSON itself is public build output). Any failure → empty
	// list, same fail-safe as an empty collection.
	const isOwner = handle === OWNER_HANDLE
	const [ownerReviews, setOwnerReviews] = useState<MemberReview[] | null>(null)
	useEffect(() => {
		if (!isOwner)
			return
		let alive = true
		fetch('/profile-reviews.json')
			.then(res => (res.ok ? res.json() : []))
			.then((data) => {
				if (alive)
					setOwnerReviews(Array.isArray(data) ? data : [])
			})
			.catch(() => {
				if (alive)
					setOwnerReviews([])
			})
		return () => {
			alive = false
		}
	}, [isOwner])
	const reviews = useMemo<MemberReview[]>(() => {
		if (isOwner)
			return ownerReviews ?? NO_REVIEWS
		return publicReviews?.length ? publicReviews.map(toMemberReview) : NO_REVIEWS
	}, [isOwner, ownerReviews, publicReviews])

	const [npStyle, setNpStyle] = useState<NpStyle>(() => readPref(NP_STYLE_KEY, NP_STYLE_OPTS, 'banner'))
	useEffect(() => {
		try {
			localStorage.setItem(NP_STYLE_KEY, npStyle)
		}
		catch { /* ignore */ }
	}, [npStyle])
	// Restore the member's saved dashboard density; this surface has no layout
	// settings menu.
	const [density] = useState(() => readPref(DENSITY_KEY, DENSITY_OPTS.map(o => o.v), 'regular'))

	const [detail, setDetail] = useState<DetailTarget | null>(null)
	// FEAT-lyrics-viewer overlay state (merge PR3 — this dashboard owns the
	// overlay mounts; component map). Two entries share one mount:
	//  - dynamic entry: NowPlaying's 가사 tap → live track id + one-shot
	//    position, refresh enabled.
	//  - debug entry: `?lyrics=<spotify_track_id>` — no playback binding, no
	//    refresh. Closing strips the param so a reload doesn't reopen it.
	// Two viewers share one overlay slot (discriminated by `kind`):
	//  - live   → the immersive LyricsViewer (NowPlaying tap: live track id +
	//             one-shot position, refresh enabled).
	//  - static → the LyricsSheet (FEAT-lyrics-sheet): a bright reading document
	//             for review writing. TrackRow `lyrics` actions (AlbumDetail
	//             tracklist / memo window / LikedBoard) + the `?lyrics=` debug
	//             entry, all non-live (no playback binding). `meta` carries the
	//             header identity the reads don't (title/artist/album/cover).
	const [lyrics, setLyrics] = useState<LiveLyrics | StaticLyrics | null>(() => {
		if (typeof window === 'undefined')
			return null
		try {
			const id = new URLSearchParams(window.location.search).get('lyrics')
			return id ? { kind: 'static', trackId: id } : null
		}
		catch {
			return null
		}
	})
	// live: NowPlaying's own 가사 tap (OverviewDash → onOpenLyrics prop below),
	// dashboard-internal only. The cross-island entry (PocketTray's 가사, via
	// the `ent:open-live-lyrics` event) now opens through `PocketBuckit.tsx`'s
	// own listener instead (ARCH-global-playback-experience Step 2) — this
	// dashboard no longer listens for that event, so the two entries don't
	// double-open the same overlay on this route.
	const openLyrics = (t: LyricsOpenTarget) => setLyrics({ kind: 'live', trackId: t.trackId, progressMs: t.progressMs, progressAtMs: t.progressAtMs, durationMs: t.durationMs, albumCoverUrl: t.albumCoverUrl, track: t.track, artist: t.artist, artists: t.artists })
	const openStaticLyrics = (spotifyTrackId: string, meta?: LyricsSheetMeta) => setLyrics({ kind: 'static', trackId: spotifyTrackId, meta })
	const closeLyrics = () => {
		// A sheet opened by the live viewer's 전체 가사 returns to a viewer. That
		// viewer is the site-wide host's (PocketBuckit) — the same component, read
		// fresh from where playback is now.
		const back = lyrics?.kind === 'static' && lyrics.fromViewer
		setLyrics(null)
		if (back)
			reopenPlaybackLyrics()
		try {
			const url = new URL(window.location.href)
			url.searchParams.delete('lyrics')
			replacePageUrl(url)
		}
		catch { /* ignore */ }
	}
	// Latest in-session memo edits keyed by bucket-item id — same stale-snapshot
	// merge before opening AlbumDetail so stale bucket snapshots cannot overwrite edits.
	const memoEdits = useRef<Map<string, { note: string | null, prepTonight: boolean }>>(new Map())
	const onMemoSaved = (itemId: string, memo: { note: string | null, prepTonight: boolean }) => {
		memoEdits.current.set(itemId, memo)
	}
	const openDetail = (a: DetailTarget) => {
		const edit = a.itemId ? memoEdits.current.get(a.itemId) : undefined
		setDetail(edit ? { ...a, note: edit.note, prepTonight: edit.prepTonight } : a)
	}

	const panels: { id: string, node: ReactNode }[] = [
		// SEC-member-listening-data-boundary Step 1 — `isOwner` is the same page-vs-
		// OWNER_HANDLE comparison the 평론 source already branches on, and
		// MemberProfile has proved the page handle equals the AUTHED /api/me handle
		// before this module mounts. It gates the widgets backed by an owner-global
		// listening read (see OverviewDash's OWNER_ONLY_WIDGETS, StatsTab and
		// BucketBoard's 최근 들은 앨범 strip). The backend's `require_owner` is the
		// real boundary; this stops a member's browser making the request at all.
		{ id: 'overview', node: <OverviewDash isOwner={isOwner} npStyle={npStyle} setNpStyle={setNpStyle} onOpen={openDetail} goBucket={() => onSelectTab('bucket')} reviews={reviews} onOpenLyrics={openLyrics} onOpenTrackLyrics={openStaticLyrics} /> },
		// FEAT-album-review-authoring Step 4 — 평론 is owner-only (충돌 #2 + C1).
		// MemberProfile already drops the tab from the nav and refuses to activate
		// the id; this drops the PANEL, so a member's browser never mounts
		// ReviewCandidates (an authed /api/me/review-candidates read) or the draft
		// cards' /write?id= links. Two layers on purpose: the nav is what a member
		// sees, this is what their bundle runs.
		...(isOwner ? [{ id: 'reviews', node: <ReviewsTab reviews={reviews} onOpen={openDetail} /> }] : []),
		{ id: 'bucket', node: <BucketBoard isOwner={isOwner} onOpen={openDetail} reviews={reviews} active={tab === 'bucket'} /> },
		{ id: 'stats', node: <StatsTab isOwner={isOwner} onOpen={openDetail} onOpenLyrics={openStaticLyrics} /> },
		{ id: 'integration', node: <SpotifyIntegrationTab /> },
	]

	return (
		<div className="member-root" data-density={density} style={{ marginTop: 26 }}>
			{panels.map(p => (
				visited.has(p.id) ?
					<TabPanel key={p.id} active={p.id === tab}>{p.node}</TabPanel> :
					null
			))}
			{detail && <AlbumDetail album={detail} reviews={reviews} isOwner={isOwner} onClose={() => setDetail(null)} onMemoSaved={onMemoSaved} onOpenLyrics={openStaticLyrics} />}
			{lyrics?.kind === 'live' && <LyricsViewer key={lyrics.trackId} spotifyTrackId={lyrics.trackId} initialProgressMs={lyrics.progressMs} initialProgressAtMs={lyrics.progressAtMs} initialDurationMs={lyrics.durationMs} initialAlbumCoverUrl={lyrics.albumCoverUrl} initialTrack={lyrics.track} initialArtist={lyrics.artist} initialArtists={lyrics.artists} canRefresh onOpenFullLyrics={(trackId, m) => setLyrics({ kind: 'static', trackId, meta: { track: m.track, artist: m.artist, cover: m.cover }, fromViewer: true })} onClose={closeLyrics} />}
			{lyrics?.kind === 'static' && <LyricsSheet key={lyrics.trackId} spotifyTrackId={lyrics.trackId} meta={lyrics.meta} onClose={closeLyrics} />}
		</div>
	)
}
