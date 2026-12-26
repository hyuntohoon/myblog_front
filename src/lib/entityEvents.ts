// ARCH-entity-interaction-unify Step 1 — the public-safe entity-open event.
//
// `openAlbum(detail)` dispatches a window CustomEvent that the app-wide album
// overlay (components/album/AlbumOverlay, mounted in layout.astro) listens for.
// ANY surface — public review page, home tiles, search — opens the read-only
// album window by calling this, with no knowledge of the overlay or of member
// types. The member-context writable modal (memo/edit) is a SEPARATE path
// (SelfDashboard's openDetail(DetailTarget)); this event is inherently read-only, so
// it deliberately carries only public primitives — never a DetailTarget.
//
// Payload carries display identity (title/artist/cover/year) as well as the DB
// `albumId` so the overlay header paints immediately instead of flashing blank
// during the ~1s album-detail fetch on a cache miss (lib/albumDetail).

export interface OpenAlbumDetail {
  /** music-catalog album id (DB uuid). The read stack has no spotify→album resolve. */
  albumId: string
  title?: string
  artist?: string
  cover?: string | null
  year?: number | null
  /**
   * True when `albumId` is a display-only fallback (e.g. a Spotify id used
   * because a DB match wasn't found) — NOT a real catalog id. Callers that
   * still need a genuine DB `albumId` (playback, rating writes) must not fire
   * while this is set (id-namespace conflation found in
   * ARCH-entity-interaction-domain-audit item 9 review — releaseShared.tsx's
   * `dbId ?? spotify_album_id` fallback passing a foreign-namespace id).
   */
  unresolved?: boolean
  /**
   * The catalog answered that it does not have this (`unresolved`) album, so the
   * overlay says so and links the artist when the id is known. Left out when the
   * lookup itself failed: that is a load failure, not a missing album.
   */
  notInCatalog?: { artistId?: string | null }
  /**
   * FIX-auth-identity-lifecycle Step 2 — open the album's rating editor as well
   * as the overlay. Set only by the post-login resume, which is completing a
   * "로그인하고 평가 남기기" the visitor started while logged out.
   *
   * It rides the open event rather than being a second event because the editor
   * lives INSIDE the overlay this event creates: a separate signal would have to
   * win a race against a component that does not exist yet.
   */
  openRating?: boolean
}

/** Display fields allowed on a Spotify-only album fallback. */
export type UnresolvedAlbumDisplay = Omit<OpenAlbumDetail, 'albumId' | 'unresolved'>

/**
 * Build a display-only album target from a Spotify album id.
 *
 * Keeping `albumId` and `unresolved` out of `display` makes the foreign-id
 * namespace explicit and prevents callers from constructing a mismatched pair.
 */
export function openAlbumUnresolved(
  spotifyAlbumId: string,
  display: UnresolvedAlbumDisplay,
): OpenAlbumDetail {
  return {
    ...display,
    albumId: spotifyAlbumId,
    unresolved: true,
  }
}

export const ENT_OPEN_ALBUM = 'ent:open-album'

/**
 * Owner decision D2 (front UI/UX audit 2026-10-16) — dispatched on `window` by
 * layout.astro's inline head script for every popstate, before ClientRouter
 * sees it; `detail` is the popstate's state. A listener that calls
 * preventDefault() claims the pop, and the router never runs for it. Only the
 * album overlay listens: Back between its history entry and the page beneath
 * is not a navigation. See AlbumOverlay for why this has to run first.
 */
export const POPSTATE_CLAIM = 'ent:popstate-claim'

/** Open the app-wide read-only album detail overlay. No-op server-side. */
export function openAlbum(detail: OpenAlbumDetail): void {
  if (typeof window === 'undefined')
    return
  window.dispatchEvent(new CustomEvent<OpenAlbumDetail>(ENT_OPEN_ALBUM, { detail }))
}

// FIX-auth-identity-lifecycle Step 2 — the latch below exists for exactly one
// caller: another island that fires `openAlbum` from its own mount effect.
//
// `AlbumOverlay` and the post-login resume are two `client:only` islands in the
// same layout, and Astro hydrates each as its own React root. Neither one's
// effects are ordered against the other's, so a plain dispatch from a mounting
// island can land before the overlay has added its listener — and the event is
// then gone, along with the drained intent that produced it. Latching the last
// such open lets the overlay pick it up on ITS mount, whichever order they run
// in. Every ordinary caller (a click handler, long after both are hydrated)
// keeps using `openAlbum` and needs none of this.
let latchedOpen: OpenAlbumDetail | null = null

/** Open the album overlay from a mount effect, surviving island hydration order. */
export function openAlbumLatched(detail: OpenAlbumDetail): void {
  latchedOpen = detail
  openAlbum(detail)
}

/** Read + clear the latch. Called by the overlay on mount and on every open. */
export function consumeLatchedOpenAlbum(): OpenAlbumDetail | null {
  const v = latchedOpen
  latchedOpen = null
  return v
}

// ARCH-entity-interaction-unify Step 3 — a track opens the album window for its
// album (the album window is the canonical track destination in v1; play/add
// stay reserved). The read stack resolves only the DB album id, so a track with
// no `albumId` (Spotify-only hit) is non-navigable → no-op (RFC OQ4). Display
// identity (album title / artist / cover) seeds the overlay header immediately.
/* ── the unified write entry (FEAT-album-review-authoring Step 4 / C1) ────── */

export const ENT_OPEN_WRITE = 'ent:open-write'

/**
 * Open the app-wide 쓰기 sheet.
 *
 * An event rather than a direct call because the trigger and the sheet are in
 * different worlds: the trigger is the header, a plain Astro component with a
 * module script, and the sheet is a React island mounted once in layout.astro —
 * the same island-boundary shape `openAlbum` above already solves.
 *
 * No payload today. The sheet asks what to write and which album; a future
 * caller wanting to preselect an album should add a field here rather than a
 * second event, for the reason `openRating` rides `OpenAlbumDetail`.
 */
export function openWrite(): void {
  if (typeof window === 'undefined')
    return
  window.dispatchEvent(new CustomEvent(ENT_OPEN_WRITE))
}

export interface OpenTrackAlbumDetail {
  /** DB album id of the track's album; null/absent ⇒ non-navigable (no-op). */
  albumId?: string | null
  albumTitle?: string | null
  artist?: string | null
  cover?: string | null
  year?: number | null
}

/** Open the album overlay for a track's album. No-op when the album id is null. */
export function openTrackAlbum(t: OpenTrackAlbumDetail): void {
  if (!t.albumId)
    return
  openAlbum({
    albumId: t.albumId,
    title: t.albumTitle ?? undefined,
    artist: t.artist ?? undefined,
    cover: t.cover,
    year: t.year,
  })
}

// FEAT-album-review-authoring Step 1 — "my state for this album changed".
//
// The mark lives on two surfaces at once (RFC C6: the owner must be able to fix
// it from either, or they end up hand-moving albums again), and those surfaces
// are SEPARATE React roots — the app-wide album overlay in layout.astro and the
// bucket board island. Neither can hold the other's state, so the writer
// announces and every listener re-reads. Announce AFTER the server confirms:
// this event means "the stored state changed", not "someone clicked".
export interface AlbumStateChangedDetail {
  albumId: string
  /**
   * The stored value after the write, so a listener can update without a fetch.
   *
   * OPTIONAL since FEAT-album-rerating, for the same reason `rating` below is:
   * undefined means the field was NOT TOUCHED, not that the mark is now false.
   * Starting or cancelling a 재평가 rewrites the star and deliberately leaves
   * 평론 쓸 것 alone, and the profile row that triggers it does not even know
   * the mark's value (it is private and absent from the public payload). A
   * required boolean forced those call sites to invent `false`, which listeners
   * would have applied as an unmark.
   */
  reviewCandidate?: boolean
  /**
   * ARCH-bucket-album-modal-unification Step 1 — the stored 평가 rating after
   * the write (null when cleared), so the bucket board's tile score badge can
   * update live without a refetch. Undefined on a mark-only write (the field
   * genuinely wasn't touched, unlike null which means "cleared").
   */
  rating?: number | null
}

export const ENT_ALBUM_STATE_CHANGED = 'ent:album-state-changed'

/** Announce a confirmed change to my state for an album. No-op server-side. */
export function notifyAlbumStateChanged(detail: AlbumStateChangedDetail): void {
  if (typeof window === 'undefined')
    return
  window.dispatchEvent(new CustomEvent<AlbumStateChangedDetail>(ENT_ALBUM_STATE_CHANGED, { detail }))
}

// FEAT-playback-bucket-player Step 6/6b follow-up — the playback panel's 가사
// entry is a site-wide island (`PocketBuckit`, layout-mounted), and this is the
// "app-wide event like albums" the panel's own NOOP comment named as the fix:
// same shape as `openAlbum`/`ENT_OPEN_ALBUM`.
//
// CORRECTED (ARCH-playback-authority-convergence Step 1). This block used to say
// the live `LyricsViewer` overlay "only exists inside `SelfDashboard`" and that a
// listener "only exists where `SelfDashboard` is mounted", so opening it from
// elsewhere was a no-op. That stopped being true when `ARCH-global-playback-
// experience` Step 2 relocated the host: the single listener is in
// `PocketBuckit.tsx`, which is layout-mounted, so this event opens the viewer on
// ANY route. `SelfDashboard` no longer listens for it at all — it still renders a
// `LyricsViewer` for its own dashboard-internal 가사 tap, which is a direct call,
// not this event.
export interface OpenLiveLyricsDetail {
  /** Spotify track id — `GET /api/lyrics/{id}` takes this, not a DB id. */
  trackId: string
  progressMs: number | null
  /** `performance.now()`-timeline instant `progressMs` was measured at. */
  progressAtMs: number | null
  durationMs: number | null
  albumCoverUrl: string | null
  track: string | null
  artist: string | null
  artists: Array<{ id: string, name: string }>
}

export const ENT_OPEN_LIVE_LYRICS = 'ent:open-live-lyrics'

/** Open the live lyrics viewer for whatever is currently playing. No-op server-side. */
export function openLiveLyrics(detail: OpenLiveLyricsDetail): void {
  if (typeof window === 'undefined')
    return
  window.dispatchEvent(new CustomEvent<OpenLiveLyricsDetail>(ENT_OPEN_LIVE_LYRICS, { detail }))
}
