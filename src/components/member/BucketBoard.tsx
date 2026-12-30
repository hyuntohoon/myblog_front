// Member dashboard — 평론 버킷 board (nested, API-backed).
//
// Crate-gallery redesign (FEAT-crate-redesign): each bucket is a distinct card
// with a colored left spine, status dot + label, and a wrap-grid of large album
// covers (replacing the old horizontal-scroll chip row). New affordances:
//   · per-bucket accent color picker (PATCH color — already in the contract)
//   · rating chips on covers inside the single "평론 완료" (is_done) bucket,
//     read from the member's own reviews (no extra backend call)
//   · drag a bucket BETWEEN cards (the gaps show a red insertion line) to
//     reorder it / un-nest it to the top level; drop a bucket ON another card
//     to nest it as a child. Drag an album onto a cover to reorder, or onto a
//     card to move it between buckets.
//   · a single 휴지통 dock card (center-bottom of the viewport) that appears
//     ONLY while dragging — no backdrop blur, so the other buckets stay crisp
//     as drop targets. Drop an album → recoverable trash; a bucket → confirm +
//     delete (cascades server-side; bucket delete is not recoverable).
//   · recoverable album trash (localStorage stash + restore via re-add)
// Wires to the nested-bucket backend via src/lib/buckets.ts (parent_id +
// recursive GET + PUT /{id}/move + PATCH color).
import { LIB_SORT_OPTS, SORT_OPTS, sortAlbums } from '@lib/albumSort'
import type { SavedAt, SortMode } from '@lib/albumSort'
import type { DetailTarget, MemberReview } from '@lib/member'
import type { AddOutcome } from './AddAlbumModal'
import type { BoardAlbum, BoardBucket } from '@lib/buckets'
import type { PbBoardDropDetail, PbOpenStateDetail } from '@lib/pocketBuckit/events'
import type { Dispatch, SetStateAction } from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ANONYMOUS_IDENTITY, getAuthIdentity, subscribeAuthIdentity } from '@lib/authIdentity'
import * as api from '@lib/buckets'
import { findBucket, isManualAddTarget, PLAYBACK_KIND, SLIB_KIND, subtreeHas, visit } from '@lib/buckets'
import { canAcceptAlbumDrag, canAcceptBucketDrag, memberAcceptsLabel, routeAlbumDrop } from '@lib/boardDnd'
import type { DragPayload } from '@lib/entityDrag'
import { bucketDrag, memberRef, toDndItem } from '@lib/entityDrag'
import { crMeta, isSystemBucket, systemBucketInSubtree, systemBucketLabel } from '@lib/bucketLifecycle'
import { artistHref } from '@lib/entityLinks'
import { OWNER_HANDLE } from '@lib/member'
import { bucketStore, useBucketStore } from '@lib/pocketBuckit/bucketStore'
import { PB_BOARD_DND_END_EVENT, PB_BOARD_DND_START_EVENT, PB_BOARD_DROP_EVENT, PB_CLOSED_EVENT, PB_DND_END_EVENT, PB_DND_START_EVENT, PB_OPEN_STATE_EVENT, PB_TOGGLE_EVENT } from '@lib/pocketBuckit/events'
import { restoreAlbumItem } from '@lib/pocketBuckit/itemDetails'
import { prefetchAlbumDetail } from '@lib/albumDetail'
import { playbackSession } from '@lib/playback/session'
import type { ResearchStatus } from '@lib/research'
import { RESEARCH_STATUS_LABEL, researchStatusColor, useResearchStatusMap } from '@lib/research'
import { useDismissable } from '@lib/useDismissable'
import { BucketPickerSheet } from './BucketPickerSheet'
import AddAlbumModal from './AddAlbumModal'
import AddArtistModal from './AddArtistModal'
import { ActionSheet } from './ActionSheet'
import type { SheetAction } from './ActionSheet'
import { ENT_ALBUM_STATE_CHANGED, notifyAlbumStateChanged } from '@lib/entityEvents'
import type { AlbumStateChangedDetail } from '@lib/entityEvents'
import type { PlannedRating } from '../album/plannedRatings.api'
import type { MyRerating } from '../album/reratings.api'
import { fetchMyPlannedRatings, markPlannedRating, unmarkPlannedRating } from '../album/plannedRatings.api'
import { fetchMyReratings, startRerating } from '../album/reratings.api'
import type { MemberRating } from '../album/reviews.api'
import { fetchMemberProfile, fetchMyAlbumStates, putMyAlbumState } from '../album/reviews.api'
import { listRecentlyListened } from './spotify.api'
import type { SpotifyLibraryAlbumState } from './spotify.api'
import { useSpotifyLibrary } from './useSpotifyLibrary'
import { AlbumArt, SectionTitle } from './ui'
import { PlaybackQueue, usePlaybackViewModel } from './playback/PlaybackPanel'
import { AlbumCard } from '@components/shared/AlbumCard'
import type { AlbumCardCapabilities } from '@components/shared/AlbumCard'

// Module-level drag payload (native DnD can't carry live object refs reliably).
// ARCH-entity-interaction-v2 Step 3 — this is now the shared `DragPayload` (E2,
// @lib/entityDrag), built identically by every drag source here and by the Pocket tray.
// The drop routing/acceptance rules still live in @lib/boardDnd and still consume the
// legacy `DndItem`; each read site adapts with `toDndItem` at the boundary, so the rules
// are reused verbatim rather than rewritten. This component owns only the gesture wiring.
let dnd: DragPayload | null = null
// 'member' (not 'album') — a drag of ANY member kind: album / track / artist / review /
// playback / snapshot. Same E2 rename as `DndItem.kind`.
type DragKind = 'member' | 'bucket' | null

// Synthetic id of the read-only 최근 들은 앨범 strip (never persisted server-side).
const RECENT_ID = '__recent__'
// FEAT-rating-smart-collections Step 4 — synthetic ids for the two static
// rating tiles. Never sent to the backend, never a review_buckets row; used
// only as this component's own DetailTarget.bucketId / AlbumChip.bucketId.
const RATING_DONE_ID = '__rating_done__'
const RATING_PLANNED_ID = '__rating_planned__'
// FEAT-album-rerating — 다시 들어볼 앨범. Same synthesized-tile mechanism as the
// two above: `pending_reratings` is its own table, never a review_buckets row.
// That is what makes "평가가 완료되면 스태틱 버킷에서도 삭제" hold with no code
// here — the tile is a VIEW of that table, and the server deletes the row in the
// same write that saves the new star.
const RATING_RERATE_ID = '__rating_rerate__'
// Recoverable album trash, mirrored to localStorage so it survives reloads. One key per
// account: the entries hold that account's albums, bucket ids and memos.
const TRASH_KEY_PREFIX = 'lf_crate_trash:'
// The key every account on the device used to share.
const LEGACY_TRASH_KEY = 'lf_crate_trash'
// Last-seen 최근 들은 앨범 strip, cached so it paints instantly on the next mount
// (tab switch / navigation) while the worker-fed list revalidates in the
// background — kills the empty-then-pop flash. See the recent-strip effect.
const RECENT_KEY = 'lf_crate_recent'

// Curated editorial palette — muted oklch siblings of the brand red. `null` key
// is the default ink (no stored color). Mirrors the design prototype.
const BUCKET_COLORS: { key: string, label: string, color: string | null }[] = [
  { key: 'ink', label: '기본', color: null },
  { key: 'red', label: '레드', color: '#c8332b' },
  { key: 'amber', label: '앰버', color: 'oklch(0.66 0.12 70)' },
  { key: 'green', label: '그린', color: 'oklch(0.58 0.10 155)' },
  { key: 'blue', label: '블루', color: 'oklch(0.56 0.10 245)' },
  { key: 'violet', label: '바이올렛', color: 'oklch(0.55 0.11 300)' },
]

// item_type → Korean label for the per-bucket type-filter chips + the non-album
// tile badge. 'album' is the default kind; the others are the generalized-
// membership kinds (FEAT-pocket-buckit Step 5). Mirrors PocketTray's table.
const ITEM_TYPE_LABEL: Record<string, string> = {
  album: '앨범',
  track: '곡',
  artist: '아티스트',
  review: '평론',
  playback: '재생',
  snapshot: '통계',
}

// Read a cached array seed from localStorage (SWR first paint). Returns null on
// miss / parse error / non-array so callers fall back to the loading state.
function readSeed<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed))
        return parsed as T
    }
  }
  catch { /* ignore */ }
  return null
}

// FEAT-my-buckit-artist Step 4: a row in the ＋버킷 create-type menu (General/Artist).
const CREATE_MENU_ROW: React.CSSProperties = { display: 'block', width: '100%', textAlign: 'left', padding: '9px 11px', background: 'none', border: 'none', borderRadius: 6, cursor: 'pointer', color: 'var(--color-text)', fontSize: 13.5 }

// ── tree helpers ────────────────────────────────────────────────────────────
const clone = (t: BoardBucket[]): BoardBucket[] => JSON.parse(JSON.stringify(t))
// FEAT-my-buckit-artist: the board-level type filter. Keeps any bucket of the
// selected type PLUS every ancestor on the path to a match (so a nested match is
// never flattened — the path stays visible). 'all' returns the tree untouched.
function pruneByType(buckets: BoardBucket[], type: 'all' | 'general' | 'artist'): BoardBucket[] {
  if (type === 'all')
    return buckets
  const out: BoardBucket[] = []
  for (const b of buckets) {
    const children = pruneByType(b.children, type)
    if (b.type === type || children.length > 0)
      out.push({ ...b, children })
  }
  return out
}
function removeBucketNode(buckets: BoardBucket[], id: string): BoardBucket | null {
  let removed: BoardBucket | null = null
  const rec = (arr: BoardBucket[]): boolean => {
    const i = arr.findIndex(b => b.id === id)
    if (i >= 0) {
      removed = arr[i]
      arr.splice(i, 1)
      return true
    }
    for (const b of arr) {
      if (rec(b.children))
        return true
    }
    return false
  }
  rec(buckets)
  return removed
}
function projectedBucketMove(tree: BoardBucket[], bucketId: string, parentId: string | null, beforeId: string | null): { tree: BoardBucket[], position: number } | null {
  const next = clone(tree)
  const moved = removeBucketNode(next, bucketId)
  if (!moved)
    return null
  const siblings = parentId == null ? next : findBucket(next, parentId)?.children
  if (!siblings)
    return null
  const beforeIndex = beforeId == null ? -1 : siblings.findIndex(bucket => bucket.id === beforeId)
  const position = beforeIndex < 0 ? siblings.length : beforeIndex
  siblings.splice(position, 0, moved)
  return { tree: next, position }
}
function projectedBucketDelete(tree: BoardBucket[], bucketId: string): BoardBucket[] {
  const next = clone(tree)
  removeBucketNode(next, bucketId)
  return next
}
function countAlbums(b: BoardBucket): number {
  let n = b.albums.length
  for (const c of b.children)
    n += countAlbums(c)
  return n
}
function findAlbum(buckets: BoardBucket[], itemId: string): { album: BoardAlbum, bucketName: string } | null {
  let f: { album: BoardAlbum, bucketName: string } | null = null
  visit(buckets, (b) => {
    const a = b.albums.find(x => x.itemId === itemId)
    if (a)
      f = { album: a, bucketName: b.name }
  })
  return f
}

// The bucket that currently holds an item with this itemId, wherever in the tree
// it now lives — BUG-21: a temp tile from copyAlbum can be dragged to a different
// bucket (insertAlbum) before its addBucketItem round-trip resolves, so the
// resolve handler must not assume it's still in the bucket the copy started in.
function findBucketByItemId(buckets: BoardBucket[], itemId: string): BoardBucket | null {
  let f: BoardBucket | null = null
  visit(buckets, (b) => {
    if (!f && b.albums.some(a => a.itemId === itemId))
      f = b
  })
  return f
}

// First album anywhere in the tree with this albumId — used to paint a copy's
// optimistic tile with real cover/title (a cross-bucket / library copy isn't in the
// recent strip), instead of a "…" placeholder until the server round-trip lands.
function findAlbumByAlbumId(buckets: BoardBucket[], albumId: string): BoardAlbum | null {
  let f: BoardAlbum | null = null
  visit(buckets, (b) => {
    const a = b.albums.find(x => x.albumId === albumId)
    if (a && !f)
      f = a
  })
  return f
}

// ── per-bucket view controls (FEAT-bucket-organize) ─────────────────────────-
// Each review bucket carries its OWN transient sort / group / genre-filter,
// remembered per bucket in localStorage (keyed by bucket id) so it survives
// reload/navigation. The controls live INSIDE each bucket card; bucket boundaries
// are always kept (no cross-bucket flattening). Sort reorders the bucket's covers;
// group splits them into per-artist / per-genre sections within the card; the
// genre filter narrows that bucket to selected tier-0 genres (OQ4 high-confidence
// labels). DnD stays live in every mode — dragging to reorder a bucket whose view
// is non-default first BAKES the current display order into the persisted
// `position` and resets that bucket to the manual/none view (so the drop lands
// where it looks). The special Spotify-library bucket gets its own sort set
// (FEAT-spotify-library-autosync): Spotify saved time instead of manual order,
// newest-saved first by default, and no drag-reorder to bake into.
type GroupMode = 'none' | 'artist' | 'genre'
interface BucketView { sort: SortMode, group: GroupMode, genreFilter: string[], typeFilter: string[] }
const VIEW_KEY = 'lf_bucket_views'
const DEFAULT_BUCKET_VIEW: BucketView = { sort: 'manual', group: 'none', genreFilter: [], typeFilter: [] }
const DEFAULT_LIB_VIEW: BucketView = { sort: 'saved_desc', group: 'none', genreFilter: [], typeFilter: [] }
// Group label shown when an album carries no high-confidence genre (OQ4) — it
// sorts last and is never a filter chip.
const NO_GENRE = '장르 없음'
const GROUP_OPTS: { v: GroupMode, l: string }[] = [
  { v: 'none', l: '끔' },
  { v: 'artist', l: '아티스트' },
  { v: 'genre', l: '장르' },
]

function sanitizeView(p: Partial<BucketView> | undefined): BucketView {
  const sort = [...SORT_OPTS, ...LIB_SORT_OPTS].some(o => o.v === p?.sort) ? p!.sort! : 'manual'
  const group = GROUP_OPTS.some(o => o.v === p?.group) ? p!.group! : 'none'
  const genreFilter = Array.isArray(p?.genreFilter) ?
    p!.genreFilter!.filter((g): g is string => typeof g === 'string') :
    []
  const typeFilter = Array.isArray(p?.typeFilter) ?
    p!.typeFilter!.filter((t): t is string => typeof t === 'string') :
    []
  return { sort, group, genreFilter, typeFilter }
}

// The whole per-bucket view map (bucketId → BucketView), seeded from localStorage.
function readBucketViews(): Record<string, BucketView> {
  try {
    const raw = localStorage.getItem(VIEW_KEY)
    if (raw) {
      const p = JSON.parse(raw)
      if (p && typeof p === 'object' && !Array.isArray(p)) {
        const out: Record<string, BucketView> = {}
        for (const [k, v] of Object.entries(p))
          out[k] = sanitizeView(v as Partial<BucketView>)
        return out
      }
    }
  }
  catch { /* ignore */ }
  return {}
}

function isDefaultView(v: BucketView, d: BucketView = DEFAULT_BUCKET_VIEW): boolean {
  return v.sort === d.sort && v.group === d.group && v.genreFilter.length === 0 && v.typeFilter.length === 0
}

// Primary artist for grouping: the first artist_names entry, falling back to the
// first comma-token of the joined display string, then a neutral dash.
function primaryArtist(a: BoardAlbum): string {
  const n = a.artistNames?.[0]?.trim()
  if (n)
    return n
  const first = a.artist?.split(',')[0]?.trim()
  return first || '—'
}

// Per-artist groups over a (already deduped + filtered) flat album list. Groups
// are ordered by size (largest first), then artist name; within a group the active
// sort applies.
function artistGroups(albums: BoardAlbum[], sort: SortMode, savedAt?: SavedAt): { artist: string, albums: BoardAlbum[] }[] {
  const groups = new Map<string, BoardAlbum[]>()
  for (const a of albums) {
    const k = primaryArtist(a)
    const arr = groups.get(k) ?? []
    arr.push(a)
    groups.set(k, arr)
  }
  return [...groups.entries()]
    .map(([artist, gAlbums]) => ({ artist, albums: sortAlbums(gAlbums, sort, savedAt) }))
    .sort((x, y) => y.albums.length - x.albums.length || x.artist.localeCompare(y.artist, 'ko'))
}

// Primary (single-home) genre of an album: the first high-confidence label the
// backend sent (already ordered by genre position), or null → the NO_GENRE group.
function primaryGenre(a: BoardAlbum): string | null {
  const g = a.genres?.[0]?.trim()
  return g || null
}

// An album passes the genre filter when no chips are selected, or it carries at
// least one of the selected genres (any-match, OQ4 high-confidence labels).
function passesGenre(a: BoardAlbum, filter: string[]): boolean {
  if (filter.length === 0)
    return true
  const gs = a.genres ?? []
  return filter.some(f => gs.includes(f))
}

// Per-genre groups (single home = primary genre, OQ5). Same sort-within-group as
// artistGroups; the NO_GENRE group always sorts last.
function genreGroups(albums: BoardAlbum[], sort: SortMode, savedAt?: SavedAt): { genre: string, albums: BoardAlbum[] }[] {
  const groups = new Map<string, BoardAlbum[]>()
  for (const a of albums) {
    const k = primaryGenre(a) ?? NO_GENRE
    const arr = groups.get(k) ?? []
    arr.push(a)
    groups.set(k, arr)
  }
  return [...groups.entries()]
    .map(([genre, gAlbums]) => ({ genre, albums: sortAlbums(gAlbums, sort, savedAt) }))
    .sort((x, y) => {
      // NO_GENRE always last, regardless of size.
      if ((x.genre === NO_GENRE) !== (y.genre === NO_GENRE))
        return x.genre === NO_GENRE ? 1 : -1
      return y.albums.length - x.albums.length || x.genre.localeCompare(y.genre, 'ko')
    })
}

// Distinct genre labels in one bucket's albums, with counts, for its filter chip
// row. Counts every high-confidence label an album carries (not just the primary)
// so the chips mirror what a filter would surface. Frequency desc.
function albumGenres(albums: BoardAlbum[]): { label: string, count: number }[] {
  const counts = new Map<string, number>()
  for (const a of albums) {
    for (const g of a.genres ?? [])
      counts.set(g, (counts.get(g) ?? 0) + 1)
  }
  return [...counts.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((x, y) => y.count - x.count || x.label.localeCompare(y.label, 'ko'))
}

// Distinct item-types in one bucket's members, with counts, for its type-filter
// chip row (앨범/트랙/평론/…). Frequency desc; the row only shows when ≥2 types
// coexist (a single-type bucket needs no filter). FEAT-pocket-buckit multi-type.
function albumTypes(albums: BoardAlbum[]): { type: string, count: number }[] {
  const counts = new Map<string, number>()
  for (const a of albums)
    counts.set(a.itemType, (counts.get(a.itemType) ?? 0) + 1)
  return [...counts.entries()]
    .map(([type, count]) => ({ type, count }))
    .sort((x, y) => y.count - x.count || x.type.localeCompare(y.type))
}

// An item passes the type filter when no types are selected, or its itemType is
// among the selected set (any-match, mirrors passesGenre).
function passesType(a: BoardAlbum, filter: string[]): boolean {
  return filter.length === 0 || filter.includes(a.itemType)
}

// The order the bucket's covers appear under the active view — the FULL set
// (filter-independent, so nothing is lost), as item ids. Used to bake a non-default
// view into manual `position` on a drag-reorder (the drop then lands where it
// looks, and the bucket flips back to the manual/none view).
function displayOrder(albums: BoardAlbum[], view: BucketView): string[] {
  if (view.group === 'none')
    return sortAlbums(albums, view.sort).map(a => a.itemId)
  const groups = view.group === 'genre' ?
    genreGroups(albums, view.sort) :
    artistGroups(albums, view.sort)
  return groups.flatMap(g => g.albums.map(a => a.itemId))
}

// ── status meta ───────────────────────────────────────────────────────────--
// The lifecycle-tag rule (`crMeta` + `collectItems` + `isResearchEngaged` +
// `TOLISTEN_KIND`) now lives in @lib/bucketLifecycle (REFACTOR-frontend-member-
// surface Step 3), unit-tested by member/bucketLifecycle.test.ts.

// BUG-playback-system-bucket-cascade — why a delete was refused. Two distinct cases, and
// conflating them would be the unhelpful half: the bucket IS the system bucket (nothing to
// do about it), versus the bucket CONTAINS one (fixable — move it out and the delete works).
// The second case names the offender, because "move it out first" needs a referent.
function deleteBlockedMessage(target: BoardBucket, blockedKind: string): string {
  const label = systemBucketLabel(blockedKind)
  return target.kind === blockedKind ?
    '기본 버킷은 삭제할 수 없어요' :
    `안에 있는 ${label}부터 밖으로 옮겨 주세요`
}

// Effective accent color: an explicit user color wins, else the neutral ink (top
// level) / hairline (nested) default. (Direction B dropped the old name-regex
// urgency accent — no typed field encodes a deadline.)
function crColor(b: BoardBucket, depth: number): string {
  if (b.color)
    return b.color
  return depth ? 'var(--color-border)' : 'var(--color-text)'
}

function CrStatus({ b }: { b: BoardBucket }) {
  const m = crMeta(b)
  if (m.tag == null)
    return null
  const ink = b.color || 'var(--color-faded)'
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' }}>
      <span style={{ width: 6, height: 6, borderRadius: 6, background: ink, flex: '0 0 auto' }} />
      <span className="meta" style={{ color: ink, letterSpacing: '0.1em' }}>{m.tag}</span>
    </span>
  )
}

// ── spotify-library badge meta ───────────────────────────────────────────────
// Per-album sync state, joined to a cover by album_id from the
// /spotify-library/state map → the last reconcile outcome (dot color). Rendered
// only inside the special library bucket.
function slibStateColor(state: string): string {
  if (state === 'synced')
    return 'oklch(0.58 0.10 155)' // 녹 — Spotify matches intent
  if (state === 'failed')
    return 'var(--color-accent)' // 적 — a write errored
  if (state === 'needs_attention')
    return 'oklch(0.66 0.12 70)' // 주 — scope / reauth
  return 'var(--color-faded)' // 회 — pending (not yet reconciled)
}

// State dot (top-right) overlaid on a library cover. FEAT-spotify-library-autosync
// dropped the 내가 추가 / 기존 source pill with the section split — provenance still
// decides what may be trashed (the trash dock names the reason on a refused drop).
function SlibBadges({ row }: { row: SpotifyLibraryAlbumState }) {
  return (
    <span
	title={row.state === 'failed' ? 'Spotify에 반영하지 못했어요' : row.state === 'needs_attention' ? 'Spotify를 다시 연결해 주세요' : undefined}
	style={{ position: 'absolute', top: 6, right: 6, width: 10, height: 10, borderRadius: 10, background: slibStateColor(row.state), border: '1.5px solid var(--color-bg)' }}
    />
  )
}

// ── per-cover research affordance ───────────────────────────────────────────
// A small dot at the cover's bottom-left that opens the research slide-over.
// `status` is resolved by the board (one batched GET /api/research/status poll ⊕
// the bucket-payload seed) — NOT a per-cover note GET. The old per-cover fetch
// fired album-count concurrent requests on mount and throttled the Lambda → 503s.
function CoverResearchBadge({ status, active, onOpen }: { status: ResearchStatus | null, active: boolean, onOpen: () => void }) {
  const show = active || status != null
  const color = show ? researchStatusColor(status) : 'var(--color-bg)'
  const title = show && status ? `조사 노트: ${RESEARCH_STATUS_LABEL[status]}` : '조사 노트'
  return (
    <button
	type="button"
	className="rsh-cover-badge"
	title={title}
	aria-label="조사 노트 열기"
	style={{ background: color, borderColor: show ? 'var(--color-bg)' : 'var(--color-border)' }}
	onClick={(e) => {
        e.stopPropagation()
        onOpen()
      }}
    />
  )
}

interface AlbumChipProps {
  album: BoardAlbum
  bucketId: string
  /**
   * FEAT-my-buckit-artist: the parent bucket's TYPE ('general' | 'artist').
   * An Artist bucket's per-cover insert target only accepts an artist→artist
   * reorder; a foreign album/track bubbles up to the bucket-level expansion drop.
   */
  bucketType?: string
  rated: boolean
  score: number | null
  onOpen: (t: DetailTarget) => void
  copySource?: boolean
  /**
   * FEAT-my-buckit — a transient 'NEW' dot: this item just entered the bucket via
   * a genuine drag (copy-in / cross-bucket move-in). In-memory, self-clears in 8s
   * or on tray collapse. Copy sources (recent strip) / library chips pass none.
   */
  isNew?: boolean
  /**
   * This chip lives in the spotify_library bucket: it drags as a COPY (drop into
   * another bucket copies it, leaving the library row intact) yet keeps its itemId
   * so a myblog_added album can still be trashed. Pre-existing albums can't.
   */
  fromLib?: boolean
  /**
   * Spotify-library sync row for this album (source/state badges) when inside
   * the special library bucket; absent for every other surface.
   */
  libRow?: SpotifyLibraryAlbumState | null
  /**
   * FEAT-bucket-identity Direction B — this album is in the member's listened
   * set AND not yet reviewed, so the cover shows the quiet "이미 들음 → 평론
   * 가능" hint. Computed by the card from the board's listenedAlbumIds set.
   */
  listened?: boolean
  draggingId: string | null
  setDraggingId: (id: string | null) => void
  setDragKind: (k: DragKind) => void
  onInsert?: (itemId: string, fromBucketId: string, beforeItemId: string) => void
  /**
   * FEAT-album-research-notes: per-cover research dot + (in 'selected' mode) the
   * auto-research checkbox. Only passed for normal-bucket covers (not the recent
   * strip / Spotify-library bucket).
   */
  /**
   * FEAT-album-review-authoring Step 1 — I marked this album "평론 쓸 것".
   * Private to me; this board is my own dashboard, and the mark is never sent
   * to a public surface.
   */
  marked?: boolean
  /** Flip the mark. Absent for non-album members and library copy sources. */
  onToggleMark?: () => void
  research?: { mode: string, selected: boolean, status: ResearchStatus | null, onOpen: () => void, onToggleSelected: (next: boolean) => void }
  /**
   * Touch fallback (coarse pointers): open the album action sheet. The ⋯ button
   * shows only on hover (desktop) / always (touch); it never affects the drag
   * path. Absent → no button (the read-only recent strip passes none? it DOES
   * pass it as a copy source).
   */
  onTouchActions?: () => void
}

// ARCH-bucket-album-modal-unification Step 1 — shared with the research-badge
// reroute below, so both the tile's main open action and its corner research
// dot build the SAME DetailTarget for the unified modal (only `focusResearch`
// differs).
function albumDetailTarget(album: BoardAlbum, bucketId: string, copySource?: boolean, fromLib?: boolean): DetailTarget {
  return {
    album: album.title,
    artist: album.artist,
    real: true,
    albumId: album.albumId!,
    cover: album.cover,
    year: album.year,
    writable: !copySource && !fromLib,
    bucketId,
    itemId: album.itemId,
    note: album.note ?? null,
    prepTonight: album.prepTonight ?? false,
  }
}

function albumChipDrag(album: BoardAlbum, bucketId: string, copySource?: boolean, fromLib?: boolean, source?: string): DragPayload {
  if (copySource)
    return { ref: memberRef({ albumId: album.albumId }), origin: { kind: 'external', fromBucketId: bucketId, itemType: 'album', copies: true } }
  if (fromLib)
    return { ref: memberRef({ albumId: album.albumId }), origin: { kind: 'library', itemId: album.itemId, fromBucketId: bucketId, itemType: 'album', source } }
  return { ref: memberRef(album), origin: { kind: 'internal', itemId: album.itemId, fromBucketId: bucketId, itemType: album.itemType } }
}

function BucketAlbumBadges({ album, rated, score, copySource, libRow, listened, marked, onToggleMark, research, isNew }: Pick<AlbumChipProps,  'album' | 'rated' | 'score' | 'copySource' | 'libRow' | 'listened' | 'marked' | 'onToggleMark' | 'research' | 'isNew'>) {
  return (
    <>
      {isNew && (
        <span
	aria-label="새로 담음"
	style={{ position: 'absolute', top: -4, right: -4, width: 10, height: 10, borderRadius: '50%', background: 'var(--color-accent)', boxShadow: '0 0 0 2px var(--color-bg)' }}
        />
      )}
      {libRow && <SlibBadges row={libRow} />}
      {/* ARCH-bucket-album-modal-unification Step 1 — the numeric score badge now
          shows whenever a rating exists, independent of bucket.isDone (previously
          gated by `rated` alongside 미평가, so a rating made while organizing left
          zero visible trace). 평론함/미평가 gate on `score == null` instead of
          `!rated`/`rated` respectively so exactly one top-right badge ever shows. */}
      {!copySource && !libRow && score == null && album.alreadyReviewed && (
        <span className="mono" style={{ position: 'absolute', top: 0, left: 0, fontSize: 'var(--text-3xs)', letterSpacing: '0.06em', color: '#fff', background: 'var(--color-accent)', padding: '3px 6px' }}>평론 있음</span>
      )}
      {score != null && (
        <span className="mono" style={{ position: 'absolute', top: 6, right: 6, fontSize: 'var(--text-xs)', fontWeight: 600, color: 'var(--color-bg)', background: 'var(--color-text)', padding: '2px 6px', borderRadius: 3 }}>{score.toFixed(1)}</span>
      )}
      {score == null && rated && (
        <span className="mono" style={{ position: 'absolute', top: 6, right: 6, fontSize: 'var(--text-3xs)', letterSpacing: '0.05em', color: 'var(--color-subtle)', background: 'var(--color-bg)', border: '1px solid var(--color-border-soft)', padding: '2px 5px', borderRadius: 3 }}>평가 전</span>
      )}
      {listened && (
        <span
	title="이미 들은 앨범"
	aria-label="이미 들은 앨범"
	style={{ position: 'absolute', bottom: 6, right: 6, width: 10, height: 10, borderRadius: '50%', background: 'var(--color-bg)', border: '2px solid oklch(0.62 0.10 155)', boxShadow: '0 0 0 1px var(--color-bg)' }}
        />
      )}
      {research && (
        <CoverResearchBadge status={research.status} active={research.mode !== 'off'} onOpen={research.onOpen} />
      )}
      {research && research.mode === 'selected' && (
        <input
	type="checkbox"
	className="rsh-cover-check"
	checked={research.selected}
	title="자동 조사"
	aria-label="자동 조사 선택"
	onClick={e => e.stopPropagation()}
	onChange={e => research.onToggleSelected(e.target.checked)}
        />
      )}
      {onToggleMark && (
        <button
	type="button"
	className={`bb-tile-mark${marked ? ' is-marked' : ''}`}
	title={marked ? '평론 쓸 앨범 표시 해제' : '평론 쓸 앨범으로 표시 (나만 보여요)'}
	aria-label={marked ? '평론 쓸 앨범 표시 해제' : '평론 쓸 앨범으로 표시'}
	aria-pressed={marked}
	draggable={false}
	onClick={(e) => {
            e.stopPropagation()
            onToggleMark()
          }}
        >
          ✎
        </button>
      )}
    </>
  )
}

/**
 * Bucket-owned adapter. Membership identity and every operation remain closed
 * over here; AlbumCard receives only display data and declared capabilities.
 */
export function BucketAlbumCardAdapter({ album, bucketId, rated, score, onOpen, copySource, fromLib, libRow, listened, marked, onToggleMark, draggingId, setDraggingId, setDragKind, research, onTouchActions, isNew }: AlbumChipProps) {
  const albumId = album.albumId
  const open = albumId ?
    () => onOpen(albumDetailTarget(album, bucketId, copySource, fromLib)) :
    undefined
  const capabilities: AlbumCardCapabilities = albumId && onTouchActions ?
    {
      ...(open ? { open } : {}),
      add: { fire: onTouchActions, label: '앨범 메뉴', content: '⋯', className: 'bb-tile-kebab' },
      drag: albumChipDrag(album, bucketId, copySource, fromLib, libRow?.source),
    } :
    (open ? { open } : {})

  return (
    <div
	className={`lf-drag-handle bb-tile${draggingId === album.itemId ? ' lf-is-dragging' : ''}${score != null ? ' bb-tile--rated' : ''}`}
	title={`${album.title} — ${album.artist}`}
	onPointerEnter={() => albumId && prefetchAlbumDetail(albumId)}
	onPointerDown={() => albumId && prefetchAlbumDetail(albumId)}
	onDragStart={() => {
        setDraggingId(album.itemId)
        setDragKind('member')
      }}
	onDragEnd={() => {
        setDraggingId(null)
        setDragKind(null)
      }}
    >
      <AlbumCard
	data={{
          catalogAlbumId: albumId,
          spotifyAlbumId: null,
          title: album.title,
          artist: album.artist,
          artistId: album.artistId,
          cover: album.cover,
          // Bucket cards historically show title + artist only.
          year: null,
        }}
	layout="grid"
	capabilities={capabilities}
	badge={(
          <BucketAlbumBadges
	album={album}
	rated={rated}
	score={score}
	copySource={copySource}
	libRow={libRow}
	listened={listened}
	marked={marked}
	onToggleMark={onToggleMark}
	research={research}
	isNew={isNew}
          />
        )}
      />
    </div>
  )
}

// FEAT-rating-smart-collections Step 4 — 평가완료 / 평가전, two static system
// tiles rendered alongside the real bucket tree but never PART of it: neither
// is a `review_buckets` row, so they don't go through `useBucketDropTarget` /
// `routeAlbumDrop` (both of those are typed over a real BoardBucket and would
// try to call a bucket-item API this feature must never touch). This drop
// surface is intentionally self-contained — it reads the same module-level
// `dnd`/`toDndItem` every other drag source already writes to, and nothing
// else in the shared drag/drop dispatch code changes.
function RatingSmartTile({ id, title, hint, albums, ratings, onOpen, onDropAlbum, onRemove, draggingId, setDraggingId, setDragKind }: {
  id: string
  title: string
  hint: string
  albums: BoardAlbum[]
  /** Score lookup for the chip badge — 평가완료 passes the real map, 평가전 null (unrated by definition). */
  ratings: Map<string, number> | null
  onOpen: (t: DetailTarget) => void
  onDropAlbum: (albumId: string) => void
  /** Takes one album off the tile. Absent → the tile has no remove control. */
  onRemove?: (albumId: string) => void
  draggingId: string | null
  setDraggingId: (id: string | null) => void
  setDragKind: (k: DragKind) => void
}) {
  const [hot, setHot] = useState(false)

  const acceptsDrop = () => {
    const it = dnd && toDndItem(dnd)
    return !!(it && it.kind === 'member' && it.albumId)
  }

  return (
    <div
	className="panel crate-spotify"
	style={{ padding: 0, marginBottom: 22, outline: hot ? '2px solid var(--color-accent)' : 'none', outlineOffset: 2 }}
	onDragOver={(e) => {
        if (!acceptsDrop())
          return
        e.preventDefault()
        e.stopPropagation()
        setHot(true)
      }}
	onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node))
          setHot(false)
      }}
	onDrop={(e) => {
        const it = dnd && toDndItem(dnd)
        setHot(false)
        if (!it || it.kind !== 'member' || !it.albumId)
          return
        e.preventDefault()
        e.stopPropagation()
        onDropAlbum(it.albumId)
        dnd = null
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 9, padding: '12px 14px', borderBottom: '1px solid var(--color-border-soft)' }}>
        <span className="serif" style={{ fontSize: 16, fontWeight: 500, whiteSpace: 'nowrap' }}>{title}</span>
        <span className="meta">{albums.length ? `${albums.length}장` : hint}</span>
      </div>
      {albums.length > 0 && (
        <div style={{ display: 'flex', gap: 14, padding: 14, overflowX: 'auto', alignItems: 'flex-start' }}>
          {albums.map(a => (
            <div key={a.itemId} style={{ position: 'relative', flex: '0 0 116px', width: 116 }}>
              <AlbumChip
	album={a}
	bucketId={id}
	rated={ratings != null}
	score={ratings ? ratings.get(a.albumId!) ?? null : null}
	onOpen={onOpen}
	copySource
	draggingId={draggingId}
	setDraggingId={setDraggingId}
	setDragKind={setDragKind}
              />
              {onRemove && (
                <button
	type="button"
	className="iconbtn danger"
	title="빼기"
	aria-label={`${a.title} 빼기`}
	onClick={() => onRemove(a.albumId!)}
	style={{ position: 'absolute', top: 6, right: 6, zIndex: 3, background: 'var(--color-bg)' }}
                >
                  ✕
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ── bucket member tile ────────────────────────────────────────────────────--
// Album memberships use the canonical adapter. Track/review/playback/snapshot
// members retain their generalized tile because they are not album cards.
function AlbumChipRenderer({ album, bucketId, bucketType, rated, score, onOpen, copySource, fromLib, libRow, listened, marked, onToggleMark, draggingId, setDraggingId, setDragKind, onInsert, research, onTouchActions, isNew }: AlbumChipProps) {
  const [over, setOver] = useState(false)
  const dragging = draggingId === album.itemId
  // FEAT-pocket-buckit Step 5/6 — only an 'album' member has a DB album to open +
  // rating/research affordances. Every non-album kind (track/review/playback/
  // snapshot) renders as a labeled tile with a placeholder cover and no detail.
  const isAlbum = album.itemType === 'album'
  const isArtist = album.itemType === 'artist'
  const acceptCol = (): boolean => {
    const it = dnd && toDndItem(dnd)
    // Reorder-insert targets reject copy drags (recent strip) AND library drags —
    // a fromLib item must bubble to the bucket's onDrop so it COPIES instead of moving.
    if (!it || it.kind !== 'member' || it.copy || it.fromLib || !it.itemId || it.itemId === album.itemId)
      return false
    // FEAT-my-buckit-artist: inside an Artist bucket only an artist→artist reorder
    // inserts here; a foreign album/track must bubble to the bucket-level drop so it
    // EXPANDS into credited artists rather than landing as a raw member.
    if (bucketType === 'artist' && it.srcItemType !== 'artist')
      return false
    return true
  }
  return (
    <div
	style={{ position: 'relative' }}
	onDragOver={(e) => {
        if (onInsert && acceptCol()) {
          e.preventDefault()
          e.stopPropagation()
          setOver(true)
        }
      }}
	onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node))
          setOver(false)
      }}
	onDrop={(e) => {
        if (!onInsert || !acceptCol())
          return
        e.preventDefault()
        e.stopPropagation()
        const it = dnd && toDndItem(dnd)
        setOver(false)
        if (it && it.itemId && it.fromBucketId)
          onInsert(it.itemId, it.fromBucketId, album.itemId)
        dnd = null
      }}
    >
      {over && <div style={{ position: 'absolute', left: -7, top: 0, bottom: 26, width: 3, borderRadius: 2, background: 'var(--color-accent)' }} />}
      {isAlbum ?
        (
            <BucketAlbumCardAdapter
	album={album}
	bucketId={bucketId}
	bucketType={bucketType}
	rated={rated}
	score={score}
	onOpen={onOpen}
	copySource={copySource}
	fromLib={fromLib}
	libRow={libRow}
	listened={listened}
	marked={marked}
	onToggleMark={onToggleMark}
	draggingId={draggingId}
	setDraggingId={setDraggingId}
	setDragKind={setDragKind}
	onInsert={onInsert}
	research={research}
	onTouchActions={onTouchActions}
	isNew={isNew}
            />
          ) :
        (
            <div
	draggable
	onDragStart={(e) => {
          dnd = { ref: memberRef(album), origin: { kind: 'internal', itemId: album.itemId, fromBucketId: bucketId, itemType: album.itemType } }
          e.dataTransfer.effectAllowed = 'move'
          setDraggingId(album.itemId)
          setDragKind('member')
          // FEAT-pocket-buckit-viewers Track A — REVERSE of Step 6: hand this board
          // member's drag to the Pocket island (separate React root) so a Pocket target
          // (tray chip / open drawer) can preview the drop via the General/Artist accept
          // gate. The board keeps the live `dnd`; on drop the Pocket target fires
          // PB_BOARD_DROP back here and routeAlbumDrop runs the actual add/expand.
          // Step 3: the wire carries the payload itself, not a hand-rolled mirror of it.
          if (dnd)
            window.dispatchEvent(new CustomEvent<DragPayload>(PB_BOARD_DND_START_EVENT, { detail: dnd }))
        }}
	onDragEnd={() => {
          dnd = null
          setDraggingId(null)
          setDragKind(null)
          window.dispatchEvent(new CustomEvent(PB_BOARD_DND_END_EVENT))
        }}
	onClick={() => {
          // FEAT-my-buckit-artist: an artist member navigates to its /artist/[id]
          // hub (the canonical detail surface, not a modal). A drag never fires a
          // click (HTML5 DnD), so no suppressClick guard is needed.
          if (isArtist && album.artistId)
            window.location.assign(artistHref(album.artistId))
          // Other non-album members have no canonical detail target.
        }}
	className={`lf-drag-handle bb-tile${dragging ? ' lf-is-dragging' : ''}`}
	title={`${album.title} — ${album.artist}`}
            >
        <div style={{ position: 'relative' }}>
          <AlbumArt url={album.cover} label={album.title} />
          {isNew && (
            <span
	aria-label="새로 담음"
	style={{ position: 'absolute', top: -4, right: -4, width: 10, height: 10, borderRadius: '50%', background: 'var(--color-accent)', boxShadow: '0 0 0 2px var(--color-bg)' }}
            />
          )}
          <span className="mono" style={{ position: 'absolute', left: 6, top: 6, fontSize: 'var(--text-3xs)', letterSpacing: '0.06em', color: 'var(--color-bg)', background: 'color-mix(in srgb, var(--color-text) 78%, transparent)', padding: '2px 5px', borderRadius: 3 }}>{ITEM_TYPE_LABEL[album.itemType] ?? album.itemType}</span>
          {onTouchActions && (
            <button
	type="button"
	className="bb-tile-kebab"
	title="메뉴"
	aria-label="앨범 메뉴"
	draggable={false}
	onClick={(e) => {
                e.stopPropagation()
                onTouchActions()
              }}
            >
              ⋯
            </button>
          )}
        </div>
        <div style={{ marginTop: 7 }}>
          <div className="serif italic" style={{ fontSize: 13, fontWeight: 500, lineHeight: 1.2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{album.title}</div>
          <div className="mono" style={{ fontSize: 'var(--text-3xs)', letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--color-subtle)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', marginTop: 2 }}>{album.artist}</div>
        </div>
            </div>
          )}
    </div>
  )
}

function AlbumChip(props: AlbumChipProps) {
  return <AlbumChipRenderer {...props} />
}

interface Ops {
  tree: BoardBucket[]
  // The drop ops answer whether the server took the drop: a board target says 담았어요 on it.
  copyAlbum: (albumId: string, toBucketId: string) => Promise<boolean>
  // `bakeOrder` (FEAT-bucket-organize per-bucket view): when set, the destination's
  // stored order is first re-sorted to this item-id list (the bucket's current
  // display order) before the move, so a reorder done from a sorted/grouped view
  // lands where it looks. The caller then resets that bucket's view to manual.
  insertAlbum: (itemId: string, fromBucketId: string, toBucketId: string, beforeItemId: string | null, bakeOrder?: string[]) => Promise<boolean>
  // Nest a bucket as the last child of `targetId` (drop ON a card body).
  moveBucketInto: (bucketId: string, targetId: string | null) => Promise<boolean>
  // Reposition a bucket among `parentId`'s children, before `beforeId` (null =
  // append). parentId null = top level. Drives reorder + un-nest (gap drops).
  moveBucketTo: (bucketId: string, parentId: string | null, beforeId: string | null) => void
  // FEAT-my-buckit-artist: `type` ('general' | 'artist') is fixed at create.
  addBucket: (parentId: string | null, type?: 'general' | 'artist') => void
  rename: (id: string, name: string) => void
  setColor: (id: string, color: string | null) => void
  // FEAT-public-bucket-multiuser Scope A — opt the bucket in/out of public visibility.
  setIsPublic: (id: string, isPublic: boolean) => void
  requestAdd: (bucketId: string, bucketName: string, bucketType: string) => void
  // FEAT-my-buckit-artist: expand a featuring track / compilation album source into
  // its credited artists on an Artist bucket (the source row is never stored).
  expandSource: (bucketId: string, source: { albumId: string } | { trackId: string }) => Promise<boolean>
  // FEAT-playback-bucket-player Step 5 — the two Playback Bucket drop paths. Both
  // APPEND (the queue allows duplicates by design); neither plays anything, which is
  // the whole point of doing the queue a step before the player.
  queueTrack: (bucketId: string, trackId: string) => Promise<boolean>
  // A song dropped on a general bucket is kept as that song, not as its album.
  addTrack: (bucketId: string, trackId: string) => Promise<boolean>
  expandAlbumTracks: (bucketId: string, albumId: string) => Promise<boolean>
  // FEAT-album-research-notes — absent for a non-owner, like toggleMark below: research
  // runs on the owner's subscription and only the owner can read a note, so a member
  // gets neither the setting nor the cover dot that opens one.
  setResearchMode?: (bucketId: string, mode: 'off' | 'all' | 'selected') => void
  setItemSelected?: (bucketId: string, itemId: string, selected: boolean) => void
  // FEAT-album-review-authoring Step 1: flip the private editorial mark from the
  // board. The same state the album window writes — RFC C6 requires BOTH
  // surfaces to be able to fix it, or the owner goes back to hand-moving albums.
  /**
   * FEAT-album-review-authoring Step 4 — OPTIONAL, and absent for a non-owner.
   * 평론 belongs to editors (하드 룰 1), so "평론 쓸 것" is not a state a member can
   * mean; C1 says do not render what they cannot act on. Absence rather than a
   * disabled control, matching how the album panel drops the same affordance —
   * the tile pill simply is not there.
   */
  toggleMark?: (albumId: string) => void
}

// Props shared by every independently expandable inline bucket node.
// Bundled so the recursive inline list can forward them as one value.
interface SharedProps {
  ops: Ops
  onOpen: (t: DetailTarget) => void
  ratings: Map<string, number>
  /**
   * album_id → Spotify-library sync row; only populated for the special
   * spotify_library bucket so its covers get source/state badges.
   */
  libState: Map<string, SpotifyLibraryAlbumState>
  /**
   * FEAT-bucket-identity Direction B — album_ids the member has already listened
   * to, for the quiet "이미 들음 → 평론 가능" hint on not-yet-reviewed bucket
   * covers. Empty until the one-shot mount fetch resolves (or on error).
   */
  listenedAlbumIds: Set<string>
  /**
   * FEAT-album-review-authoring Step 1 — album_ids I marked "평론 쓸 것".
   * PRIVATE: only ever my own marks, and the board is my own dashboard. Empty
   * until the one-shot mount fetch resolves (or on error) — an unmarked cover
   * and an unloaded one look the same on purpose, since a wrong mark shown is
   * worse than a mark shown late.
   */
  markedAlbumIds: Set<string>
  dropTarget: string | null
  setDropTarget: (fn: string | null | ((t: string | null) => string | null)) => void
  /**
   * ARCH-entity-interaction-v2 E3 — the bucket currently rejecting the in-flight
   * drag, plus why. At most one at a time (mirrors `dropTarget`'s single-hot
   * model). Drives the "stays in place, muted, with a reason" reject visual —
   * the target never disappears or reflows, it just mutes.
   */
  dropReject: { id: string, reason: string } | null
  setDropReject: (fn: { id: string, reason: string } | null | ((t: { id: string, reason: string } | null) => { id: string, reason: string } | null)) => void
  draggingId: string | null
  setDraggingId: (id: string | null) => void
  draggingBucket: string | null
  setDraggingBucket: (id: string | null) => void
  settlingBucket: string | null
  settleBucketDrag: (id: string) => void
  setDragKind: (k: DragKind) => void
  dragKind: DragKind
  // Per-bucket sort/group/filter (FEAT-bucket-organize). Keyed by bucket id; a
  // missing entry means DEFAULT_BUCKET_VIEW. Persisted to localStorage by the board.
  bucketViews: Record<string, BucketView>
  setBucketViews: Dispatch<SetStateAction<Record<string, BucketView>>>
  // album_id → live research status (one batched GET /api/research/status poll for
  // the whole board), falling back to the bucket-payload seed. No per-cover GET.
  researchStatus: Record<string, ResearchStatus>
  // Touch fallback (coarse pointers): open the per-album / per-bucket action
  // sheet. The board owns the single open sheet + the picker it spawns; these
  // are no-ops on the drag path (desktop keeps using DnD).
  openAlbumSheet: (a: AlbumSheet) => void
  openBucketSheet: (b: BoardBucket) => void
  // FEAT-my-buckit — itemIds with a live transient 'NEW' dot (just drag-added).
  newItemIds: Set<string>
}

// A pending album action sheet — carries enough to drive the exact ops the drop
// handlers would, plus the copy/library flags so the right verbs show.
interface AlbumSheet { album: BoardAlbum, bucketId: string, copySource: boolean, fromLib: boolean, source?: string }

type BucketDropShared = Pick<SharedProps, 'dropTarget' | 'setDropTarget' | 'dropReject' | 'setDropReject'>

// One bucket-drop surface contract, shared by the object and its open content.
// The acceptance/routing decisions remain entirely in boardDnd.
function useBucketDropTarget(bucket: BoardBucket, ops: Ops, shared: BucketDropShared) {
  const { dropTarget, setDropTarget, dropReject, setDropReject } = shared
  const [received, setReceived] = useState(false)
  const receivedTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const hot = dropTarget === bucket.id
  const rejectReason = dropReject?.id === bucket.id ? dropReject.reason : null
  const acceptsDrop = (it: ReturnType<typeof toDndItem>) =>
    (it.kind === 'member' && canAcceptAlbumDrag(bucket, it)) ||
    (it.kind === 'bucket' && canAcceptBucketDrag(ops.tree, bucket, it))
  useEffect(() => () => {
    if (receivedTimer.current)
      clearTimeout(receivedTimer.current)
  }, [])
  const onDragOver = (e: React.DragEvent) => {
    const it = dnd && toDndItem(dnd)
    if (!it)
      return
    // Acceptance rules live in @lib/boardDnd (pure, unit-tested).
    if (acceptsDrop(it)) {
      e.preventDefault()
      e.stopPropagation()
      setDropTarget(bucket.id)
      setDropReject(r => (r?.id === bucket.id ? null : r))
      return
    }
    // ARCH-entity-interaction-v2 E3 — a member drag this bucket refuses: stay in
    // place, mute, name what IS accepted. No preventDefault — the drop stays
    // genuinely disallowed, this only paints the reason. Bucket-drag self/cycle
    // guards are left silent (unchanged): the matrix labels only these member
    // cells "reject"; the bucket-into-bucket cell is "nest, cycle-guarded".
    if (it.kind === 'member') {
      const label = memberAcceptsLabel(bucket)
      if (label)
        setDropReject({ id: bucket.id, reason: `${label}만 담을 수 있어요` })
    }
    // Inline descendants sit inside their parent's content drop surface. A child
    // rejection belongs to that child; never let it bubble and paint/route an
    // accepting ancestor for the same pointer position.
    e.stopPropagation()
  }
  const onDragLeave = (e: React.DragEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
      setDropTarget(t => (t === bucket.id ? null : t))
      setDropReject(r => (r?.id === bucket.id ? null : r))
    }
  }
  const onDrop = (e: React.DragEvent) => {
    const it = dnd && toDndItem(dnd)
    if (!it || !acceptsDrop(it)) {
      e.stopPropagation()
      setDropTarget(t => (t === bucket.id ? null : t))
      setDropReject(r => (r?.id === bucket.id ? null : r))
      return
    }
    e.preventDefault()
    e.stopPropagation()
    setDropTarget(null)
    setDropReject(null)
    // Route via the shared helper so every board surface and PB_BOARD_DROP apply
    // identical library/Artist/General/bucket-nesting semantics.
    let saved: Promise<boolean> = Promise.resolve(false)
    routeAlbumDrop(bucket, it, {
      tree: ops.tree,
      copyAlbum: (...args) => void (saved = ops.copyAlbum(...args)),
      insertAlbum: (...args) => void (saved = ops.insertAlbum(...args)),
      moveBucketInto: (...args) => void (saved = ops.moveBucketInto(...args)),
      expandSource: (...args) => void (saved = ops.expandSource(...args)),
      queueTrack: (...args) => void (saved = ops.queueTrack(...args)),
      addTrack: (...args) => void (saved = ops.addTrack(...args)),
      expandAlbumTracks: (...args) => void (saved = ops.expandAlbumTracks(...args)),
    })
    // A same-bucket member drop is the unchanged no-op path; every other accepted
    // route receives a distinct one-shot acknowledgement without opening the node —
    // once the server has it, since it reads 담았어요.
    void saved.then((ok) => {
      if (!ok)
        return
      setReceived(true)
      if (receivedTimer.current)
        clearTimeout(receivedTimer.current)
      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
      receivedTimer.current = setTimeout(() => {
        setReceived(false)
        receivedTimer.current = null
      }, reduced ? 600 : 780)
    })
    dnd = null
  }
  return { onDragOver, onDragLeave, onDrop, hot, rejectReason, received }
}

type BucketInlineVariant = 'manual' | 'system'
type InlineContentProps = SharedProps & { bucket: BoardBucket, depth: number, variant: BucketInlineVariant }

function BucketInlineContent(props: InlineContentProps & { dropSurface: ReturnType<typeof useBucketDropTarget> }) {
  const { bucket, depth, variant, ops, onOpen, ratings, libState, listenedAlbumIds, markedAlbumIds, setDropTarget, setDropReject, draggingId, setDraggingId, draggingBucket, setDraggingBucket, settleBucketDrag, setDragKind, bucketViews, setBucketViews, researchStatus, openAlbumSheet, openBucketSheet, newItemIds, dropSurface } = props
  const { onDragOver, onDragLeave, onDrop, hot, rejectReason } = dropSurface
  // ARCH-buckit-inline-navigation Step 1 — the richer queue view (artwork,
  // summary, play-all, reorder) already built for the Pocket tray; called
  // unconditionally (rules of hooks) even though only the playback_queue
  // branch below uses the result.
  const playbackModel = usePlaybackViewModel()
  const isPlaybackQueueContent = variant === 'system' && bucket.kind === PLAYBACK_KIND
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(bucket.name)
  const [coloring, setColoring] = useState(false)
  const [researching, setResearching] = useState(false)
  const [publicizing, setPublicizing] = useState(false)
  const [viewing, setViewing] = useState(false)
  const accent = crColor(bucket, depth)
  const isLib = bucket.kind === SLIB_KIND

  // This bucket's view + a functional setter (per-bucket; missing → default).
  const defaultView = isLib ? DEFAULT_LIB_VIEW : DEFAULT_BUCKET_VIEW
  const view = bucketViews[bucket.id] ?? defaultView
  const viewActive = !isDefaultView(view, defaultView)
  const updateView = (fn: (v: BucketView) => BucketView) =>
    setBucketViews(prev => ({ ...prev, [bucket.id]: fn(prev[bucket.id] ?? defaultView) }))
  const sortOpts = isLib ? LIB_SORT_OPTS : SORT_OPTS
  // Library covers sort by Spotify saved time (V61 spotify_added_at via the sync state).
  const savedAt: SavedAt | undefined = isLib ? a => libState.get(a.albumId ?? '')?.spotify_added_at ?? null : undefined
  const resetView = () => setBucketViews((prev) => {
    if (!prev[bucket.id])
      return prev
    const next = { ...prev }
    delete next[bucket.id]
    return next
  })
  const bucketGenreList = albumGenres(bucket.albums)
  // Item-types present in this bucket — drives the type-filter chips (only when
  // ≥2 kinds coexist; a single-type bucket needs no filter).
  const bucketTypeList = albumTypes(bucket.albums)

  // A within-bucket reorder (cover insert-before). When the view is non-default we
  // bake the current display order into manual `position` and reset the view, so the
  // drop lands where it looks (the user's "drag → becomes manual" rule).
  const handleInsert = (itemId: string, fromBucketId: string, beforeItemId: string) => {
    if (viewActive) {
      ops.insertAlbum(itemId, fromBucketId, bucket.id, beforeItemId, displayOrder(bucket.albums, view))
      resetView()
    }
    else {
      ops.insertAlbum(itemId, fromBucketId, bucket.id, beforeItemId)
    }
  }

  const renderChip = (a: BoardAlbum) => (
    <AlbumChip
	key={a.itemId}
	album={a}
	bucketId={bucket.id}
	bucketType={bucket.type}
	rated={bucket.isDone && a.itemType === 'album'}
	score={a.itemType === 'album' ? (ratings.get(a.albumId ?? '') ?? null) : null}
	libRow={isLib ? (libState.get(a.albumId ?? '') ?? null) : null}
	listened={a.albumId != null && listenedAlbumIds.has(a.albumId) && !a.alreadyReviewed}
	marked={a.albumId != null && markedAlbumIds.has(a.albumId)}
	onToggleMark={(a.itemType === 'album' && a.albumId != null && !isLib && ops.toggleMark != null) ? () => ops.toggleMark?.(a.albumId as string) : undefined}
	fromLib={isLib}
	isNew={newItemIds.has(a.itemId)}
	onOpen={onOpen}
	draggingId={draggingId}
	setDraggingId={setDraggingId}
	setDragKind={setDragKind}
	onTouchActions={() => openAlbumSheet({ album: a, bucketId: bucket.id, copySource: false, fromLib: isLib, source: isLib ? libState.get(a.albumId ?? '')?.source : undefined })}
	onInsert={isLib ? undefined : handleInsert}
	research={a.itemType !== 'album' || !ops.setItemSelected ?
		undefined :
		{
			mode: bucket.researchMode,
			selected: a.researchSelected,
			// live batched status ⊕ bucket-payload seed — no per-cover GET.
			status: researchStatus[a.albumId ?? ''] ?? a.researchStatus ?? null,
			// ARCH-bucket-album-modal-unification Step 1 — opens the SAME unified
			// modal as the main tile click (focused to its 리서치 노트 section)
			// instead of a separate rsh-modal, removing the second competing
			// destination at this corner.
			onOpen: () => {
				if (a.albumId)
					onOpen({ ...albumDetailTarget(a, bucket.id, false, isLib), focusResearch: true })
			},
			onToggleSelected: (next: boolean) => ops.setItemSelected?.(bucket.id, a.itemId, next),
		}}
    />
  )
  const addBtn = (
    <button
	type="button"
	onClick={() => ops.requestAdd(bucket.id, bucket.name, bucket.type)}
	style={{ aspectRatio: '1 / 1', display: 'grid', placeItems: 'center', fontFamily: 'var(--font-mono)', fontSize: 'var(--text-xs)', letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--color-faded)', background: 'none', border: '1px dashed var(--color-border)', borderRadius: 4, cursor: 'pointer' }}
    >
      ＋ 담기
    </button>
  )
  // This bucket's albums under its view: genre-filter, then either a flat sorted
  // list (group none) or per-artist / per-genre sections (each sorted within).
  // FEAT-spotify-library-autosync: the library is ONE list under the same view
  // machinery (no 내가 넣은 / 기존 split) — provenance still gates trashing.
  const filtered = bucket.albums.filter(a => passesGenre(a, view.genreFilter) && passesType(a, view.typeFilter))
  const flatAlbums = view.group === 'none' ? sortAlbums(filtered, view.sort, savedAt) : []
  const sections: { label: string, albums: BoardAlbum[] }[] =
    view.group === 'genre' ?
      genreGroups(filtered, view.sort, savedAt).map(g => ({ label: g.genre, albums: g.albums })) :
      view.group === 'artist' ?
        artistGroups(filtered, view.sort, savedAt).map(g => ({ label: g.artist, albums: g.albums })) :
        []
  const sectionLabelStyle: React.CSSProperties = { gridColumn: '1 / -1', fontSize: 'var(--text-3xs)', letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--color-subtle)', marginTop: 2 }
  const filteredEmpty = bucket.albums.length > 0 && filtered.length === 0

  return (
    <div
	title={rejectReason ?? undefined}
	data-dropreject={rejectReason ? 'true' : undefined}
	onDragOver={onDragOver}
	onDragLeave={onDragLeave}
	onDrop={onDrop}
	style={{
        background: depth ? 'color-mix(in srgb, var(--color-paper) 55%, var(--color-bg))' : 'var(--color-paper)',
        borderWidth: 1,
        borderStyle: 'solid',
        borderTopColor: hot ? 'var(--color-accent)' : 'var(--color-border)',
        borderRightColor: hot ? 'var(--color-accent)' : 'var(--color-border)',
        borderBottomColor: hot ? 'var(--color-accent)' : 'var(--color-border)',
        borderLeftWidth: 3,
        borderLeftColor: accent,
        borderRadius: 8,
        padding: 14,
        boxShadow: hot ? '0 0 0 3px color-mix(in srgb, var(--color-accent) 14%, transparent)' : (depth ? 'none' : '0 1px 2px rgba(26,26,26,0.05)'),
        opacity: draggingBucket === bucket.id ? 0.45 : (rejectReason ? 0.4 : 1),
        transition: 'opacity 0.12s, box-shadow 0.12s, border-color 0.12s',
      }}
    >
      {/* header — the WHOLE row is the bucket drag handle now (was just the tiny
          ⠿, which users couldn't find / grab). Disabled while renaming so the
          text field stays selectable. Child buttons still click normally. */}
      <div
	draggable={!editing}
	onDragStart={(e) => {
          dnd = bucketDrag(bucket.id, bucket.name)
          e.dataTransfer.effectAllowed = 'move'
          setDraggingBucket(bucket.id)
          setDragKind('bucket')
        }}
	onDragEnd={() => {
          dnd = null
          settleBucketDrag(bucket.id)
          setDraggingBucket(null)
          setDropTarget(null)
          setDropReject(null)
          setDragKind(null)
        }}
	style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 12, cursor: editing ? 'default' : 'grab' }}
      >
        <span
	className="mono"
	style={{ color: 'var(--color-faded)', fontSize: 16, lineHeight: 1, userSelect: 'none', flex: '0 0 auto' }}
        >
          ⠿
        </span>
        {editing ?
          (
              <input
	autoFocus
	value={name}
	onChange={e => setName(e.target.value)}
	onBlur={() => {
                  const next = name.trim() || bucket.name
                  if (next !== bucket.name)
                    ops.rename(bucket.id, next)
                  setEditing(false)
                }}
	onKeyDown={(e) => {
                  if (e.key === 'Enter')
                    e.currentTarget.blur()
                  if (e.key === 'Escape') {
                    setName(bucket.name)
                    setEditing(false)
                  }
                }}
	className="serif"
	style={{ fontSize: 17, fontWeight: 500, color: 'var(--color-text)', background: 'var(--color-bg)', border: '1px solid var(--color-accent)', borderRadius: 4, padding: '1px 7px', minWidth: 120 }}
              />
            ) :
          (
              <button
	type="button"
	onClick={() => {
                  setName(bucket.name)
                  setEditing(true)
                }}
	className="serif"
	style={{ fontSize: 17, fontWeight: 500, letterSpacing: '-0.01em', color: bucket.color || 'var(--color-text)', background: 'none', border: 'none', padding: 0, cursor: 'text', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}
	title="이름 변경"
              >
                {bucket.name}
              </button>
            )}
        <span style={{ marginLeft: 2 }}><CrStatus b={bucket} /></span>
        <span className="mono" style={{ marginLeft: 'auto', fontSize: 'var(--text-xs)', color: 'var(--color-faded)', whiteSpace: 'nowrap' }}>
          {countAlbums(bucket)}
          장
        </span>
        <div style={{ display: 'flex', gap: 2, alignItems: 'center' }}>
          <button type="button" className="iconbtn" title="버킷 색상" onClick={() => setColoring(v => !v)} style={{ padding: 0 }}>
            <span style={{ width: 13, height: 13, borderRadius: 13, background: accent, border: '1px solid var(--color-border)', display: 'block' }} />
          </button>
            <button
	type="button"
	className="iconbtn"
	title="정렬과 필터"
	aria-pressed={viewActive}
	onClick={() => setViewing(v => !v)}
	style={viewActive ? { color: 'var(--color-accent)' } : undefined}
            >
              ⇅
            </button>
          {ops.setResearchMode && (
            <button
	type="button"
	className="iconbtn"
	title="자동 조사"
	aria-pressed={bucket.researchMode !== 'off'}
	onClick={() => setResearching(v => !v)}
	style={bucket.researchMode !== 'off' ? { color: 'var(--color-accent)' } : undefined}
            >
              🔎
            </button>
          )}
          {!isLib && (
            <button
	type="button"
	className="iconbtn"
	title={bucket.isPublic ? '공개 중' : '비공개'}
	aria-pressed={bucket.isPublic}
	onClick={() => setPublicizing(v => !v)}
	style={bucket.isPublic ? { color: 'var(--color-accent)' } : undefined}
            >
              🌐
            </button>
          )}
          <button type="button" className="iconbtn" title={bucket.type === 'artist' ? '아티스트 담기' : '앨범 담기'} onClick={() => ops.requestAdd(bucket.id, bucket.name, bucket.type)}>＋</button>
          <button type="button" className="iconbtn" title="하위 버킷 만들기" onClick={() => ops.addBucket(bucket.id)}>⊞</button>
          {!isLib && (
            // Explicit rename — complements the click-the-title gesture so the
            // action is discoverable, not just an unlabeled title click.
            <button
	type="button"
	className="iconbtn"
	title="이름 변경"
	aria-label="이름 변경"
	onClick={() => {
                setName(bucket.name)
                setEditing(true)
              }}
            >
              ✎
            </button>
          )}
          {!isLib && (
            // The 버킷 동작 menu (이동/중첩 + 삭제) — now visible on every viewport
            // (was touch-only), so those actions aren't discoverable only via the
            // drag-to-trash / header-drag gestures. See .bb-bucket-actions CSS.
            <button type="button" className="iconbtn bb-bucket-actions" title="버킷 메뉴" aria-label="버킷 동작" onClick={() => openBucketSheet(bucket)}>⋯</button>
          )}
        </div>
      </div>

      {/* color picker */}
      {coloring && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
          <span className="meta">색상</span>
          <div style={{ display: 'flex', gap: 7 }}>
            {BUCKET_COLORS.map((c) => {
              const selected = c.color == null ? !bucket.color : bucket.color === c.color
              return (
                <button
	type="button"
	key={c.key}
	title={c.label}
	aria-label={`버킷 색상 ${c.label}`}
	onClick={() => {
                    ops.setColor(bucket.id, c.color)
                    setColoring(false)
                  }}
	style={{ width: 20, height: 20, borderRadius: 20, background: c.color ?? 'var(--color-text)', cursor: 'pointer', border: selected ? '2px solid var(--color-text)' : '1px solid var(--color-border)', outline: selected ? '1px solid var(--color-bg)' : 'none', outlineOffset: -3 }}
                />
              )
            })}
          </div>
        </div>
      )}

      {/* auto-research scope (off / 전체 / 선택) */}
      {researching && ops.setResearchMode && (
        <div className="rsh-mode-row">
          <span className="meta">자동 조사</span>
          <div className="rsh-seg" role="group" aria-label="자동 조사 범위">
            {(['off', 'all', 'selected'] as const).map(val => (
              <button
	key={val}
	type="button"
	className="rsh-seg-btn"
	aria-pressed={bucket.researchMode === val}
	onClick={() => ops.setResearchMode?.(bucket.id, val)}
              >
                {val === 'off' ? '끔' : (val === 'all' ? '전체' : '선택')}
              </button>
            ))}
          </div>
          {(bucket.researchMode === 'all' || bucket.researchMode === 'selected') && (
            <span className="rsh-mode-hint">
              {bucket.researchMode === 'all' ? '담는 앨범을 자동으로 조사해요' : '체크한 앨범만 조사해요'}
            </span>
          )}
        </div>
      )}

      {/* public visibility (비공개 / 공개) — FEAT-public-bucket-multiuser A3 */}
      {publicizing && !isLib && (
        <div className="rsh-mode-row">
          <span className="meta">공개</span>
          <div className="rsh-seg" role="group" aria-label="버킷 공개 여부">
            <button type="button" className="rsh-seg-btn" aria-pressed={!bucket.isPublic} onClick={() => ops.setIsPublic(bucket.id, false)}>비공개</button>
            <button type="button" className="rsh-seg-btn" aria-pressed={bucket.isPublic} onClick={() => ops.setIsPublic(bucket.id, true)}>공개</button>
          </div>
          {bucket.isPublic && <span className="rsh-mode-hint">누구나 컬렉션에서 볼 수 있어요</span>}
        </div>
      )}

      {/* per-bucket view controls — sort / group / genre filter (FEAT-bucket-organize) */}
      {viewing && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12, padding: '10px 12px', background: 'color-mix(in srgb, var(--color-paper) 60%, var(--color-bg))', border: '1px solid var(--color-border-soft)', borderRadius: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '6px 12px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span className="meta">정렬</span>
              <div className="rsh-seg" role="group" aria-label="정렬">
                {sortOpts.map(o => (
                  <button key={o.v} type="button" className="rsh-seg-btn" aria-pressed={view.sort === o.v} onClick={() => updateView(v => ({ ...v, sort: o.v }))}>{o.l}</button>
                ))}
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span className="meta">그룹</span>
              <div className="rsh-seg" role="group" aria-label="그룹">
                {GROUP_OPTS.map(o => (
                  <button key={o.v} type="button" className="rsh-seg-btn" aria-pressed={view.group === o.v} onClick={() => updateView(v => ({ ...v, group: o.v }))}>{o.l}</button>
                ))}
              </div>
            </div>
            {viewActive && (
              <button type="button" className="chip" onClick={resetView} style={{ color: 'var(--color-accent)', borderColor: 'var(--color-border-soft)' }}>초기화</button>
            )}
          </div>
          {bucketGenreList.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
              <span className="meta" style={{ marginRight: 2 }}>장르</span>
              {bucketGenreList.map(g => (
                <button
	key={g.label}
	type="button"
	className="chip"
	aria-pressed={view.genreFilter.includes(g.label)}
	onClick={() => updateView(v => ({ ...v, genreFilter: v.genreFilter.includes(g.label) ? v.genreFilter.filter(x => x !== g.label) : [...v.genreFilter, g.label] }))}
	style={view.genreFilter.includes(g.label) ? { background: 'var(--color-text)', color: 'var(--color-bg)', borderColor: 'var(--color-text)' } : undefined}
                >
                  {g.label}
                  <span style={{ marginLeft: 5, opacity: 0.6 }}>{g.count}</span>
                </button>
              ))}
            </div>
          )}
          {bucketTypeList.length >= 2 && (
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
              <span className="meta" style={{ marginRight: 2 }}>종류</span>
              {bucketTypeList.map(t => (
                <button
	key={t.type}
	type="button"
	className="chip"
	aria-pressed={view.typeFilter.includes(t.type)}
	onClick={() => updateView(v => ({ ...v, typeFilter: v.typeFilter.includes(t.type) ? v.typeFilter.filter(x => x !== t.type) : [...v.typeFilter, t.type] }))}
	style={view.typeFilter.includes(t.type) ? { background: 'var(--color-text)', color: 'var(--color-bg)', borderColor: 'var(--color-text)' } : undefined}
                >
                  {ITEM_TYPE_LABEL[t.type] ?? t.type}
                  <span style={{ marginLeft: 5, opacity: 0.6 }}>{t.count}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* cover grid — or, for the Playback Bucket, the same enhanced queue view
          (artwork/summary/play-all/reorder) the Pocket tray already uses */}
      {isPlaybackQueueContent ?
        (
          // PlaybackQueue's own CSS (pocket.css) is entirely scoped under
          // .pb-scope so the Pocket-tray atlas class names never leak
          // globally — outside the tray, `.pb-scope` is the only thing that
          // makes `.pbp-queue-*` match at all (confirmed via CDP: without
          // it, the row grid/cover sizing/handle icons render unstyled).
          <div className="pb-scope">
            <PlaybackQueue model={playbackModel} removable />
          </div>
        ) :
        (
      <div style={{ display: 'grid', gap: '14px 12px', gridTemplateColumns: 'repeat(auto-fill, minmax(112px, 1fr))' }}>
          <>
            {view.group === 'none' ?
              flatAlbums.map(renderChip) :
              sections.flatMap(s => [
                <div key={`sec-${s.label}`} className="mono" style={sectionLabelStyle}>
                  {s.label}
                  <span style={{ marginLeft: 6, color: 'var(--color-faded)' }}>{s.albums.length}</span>
                </div>,
                ...s.albums.map(renderChip),
              ])}
            {bucket.albums.length === 0 && bucket.children.length === 0 && (
              <div className="mono" style={{ gridColumn: '1 / -1', fontSize: 'var(--text-xs)', color: 'var(--color-faded)', border: '1px dashed var(--color-border)', borderRadius: 4, padding: 18, textAlign: 'center', letterSpacing: '0.04em' }}>비어 있음</div>
            )}
            {filteredEmpty && (
              <div className="mono" style={{ gridColumn: '1 / -1', fontSize: 'var(--text-xs)', color: 'var(--color-faded)', padding: '4px 0', letterSpacing: '0.04em' }}>맞는 항목이 없어요</div>
            )}
            {addBtn}
          </>
      </div>
        )}

    </div>
  )
}

// ── trash icon (simple stroke) ───────────────────────────────────────────────
function CrTrashIcon({ s = 28 }: { s?: number }) {
  return (
    <svg
	width={s}
	height={s}
	viewBox="0 0 24 24"
	fill="none"
	stroke="currentColor"
	strokeWidth="1.7"
	strokeLinecap="round"
	strokeLinejoin="round"
	aria-hidden="true"
    >
      <line x1="4" y1="7" x2="20" y2="7" />
      <path d="M9 7V5.6A1.6 1.6 0 0 1 10.6 4h2.8A1.6 1.6 0 0 1 15 5.6V7" />
      <path d="M6.3 7l.9 12.4A1.7 1.7 0 0 0 8.9 21h6.2a1.7 1.7 0 0 0 1.7-1.6L17.7 7" />
      <line x1="10" y1="10.5" x2="10" y2="17.5" />
      <line x1="14" y1="10.5" x2="14" y2="17.5" />
    </svg>
  )
}

// ── trash dock (center-bottom card, mounted only while dragging) ─────────────--
// A single solid card pinned to the bottom-center of the viewport (portaled to
// <body>). No backdrop / blur — the buckets behind it stay crisp so you can keep
// dropping onto them. Replaces the old full-height side rails (휴지통 + 최상위로
// 빼기): un-nesting now happens by dragging a bucket into a top-level gap, so the
// dock only needs to host deletion. Albums → recoverable trash; buckets → confirm.
function TrashDock({ trashCount, onTrashAlbum, onTrashBucket }: { trashCount: number, onTrashAlbum: (itemId: string, fromBucketId: string) => void, onTrashBucket: (bucketId: string) => void }) {
  const [hot, setHot] = useState(false)
  // A 기존/preexisting Spotify-library album can't be trashed (req 4): removing it
  // wouldn't delete it from Spotify and the next sync re-pulls it anyway. myblog_added
  // library albums DO trash (→ next sync removes them from Spotify).
  // `!!it.albumId`: only album members are trashable — the trash restores solely via
  // the album re-add path, so a track/artist/review/playback row (albumId null) would
  // vanish permanently on 복원. Reject the drop rather than offer a false recovery.
  const accepts = (): boolean => {
    const it = dnd && toDndItem(dnd)
    return !!it && ((it.kind === 'member' && !it.copy && !!it.albumId && !(it.fromLib && it.source === 'preexisting')) || it.kind === 'bucket')
  }
  // ARCH-entity-interaction-v2 E3 — names WHY a rejected member row can't trash,
  // mirroring the three sub-cases `accepts()` above already refuses. Bucket drags
  // always accept here (no reject cell), so this only ever runs for `it.kind ===
  // 'member'`.
  const [reject, setReject] = useState<string | null>(null)
  const rejectReason = (): string | null => {
    const it = dnd && toDndItem(dnd)
    if (!it || it.kind !== 'member' || accepts())
      return null
    if (it.copy)
      return '이 항목은 휴지통에 넣을 수 없어요'
    if (it.fromLib && it.source === 'preexisting')
      return '기존 라이브러리 앨범은 휴지통에 넣을 수 없어요'
    return '앨범만 휴지통에 넣을 수 있어요'
  }
  return (
    <div
	className="crate-trash-dock"
	onDragOver={(e) => {
        if (accepts()) {
          e.preventDefault()
          setHot(true)
          setReject(null)
        }
        else {
          setReject(rejectReason())
        }
      }}
	onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) {
          setHot(false)
          setReject(null)
        }
      }}
	onDrop={(e) => {
        if (!accepts())
          return
        e.preventDefault()
        const it = dnd && toDndItem(dnd)
        setHot(false)
        setReject(null)
        if (it && it.kind === 'member' && it.itemId && it.fromBucketId)
          onTrashAlbum(it.itemId, it.fromBucketId)
        else if (it && it.kind === 'bucket' && it.bucketId)
          onTrashBucket(it.bucketId)
        dnd = null
      }}
    >
      <div className="crate-trash-card" data-hot={hot ? 'true' : 'false'} data-reject={reject ? 'true' : undefined} title={reject ?? undefined}>
        <span className="crate-trash-ring"><CrTrashIcon s={28} /></span>
        <div>
          <div className="serif" style={{ fontSize: 21, fontWeight: 500, lineHeight: 1.2, color: hot ? 'var(--color-accent)' : 'var(--color-text)' }}>휴지통</div>
          {reject ?
            (
                <div className="mono" style={{ marginTop: 7, fontSize: 'var(--text-3xs)', letterSpacing: '0.02em', whiteSpace: 'nowrap', color: 'var(--color-faded)' }}>
                  {reject}
                </div>
              ) :
            trashCount > 0 && (
              <div className="mono" style={{ marginTop: 7, display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 'var(--text-3xs)', letterSpacing: '0.06em', whiteSpace: 'nowrap', color: hot ? 'var(--color-accent)' : 'var(--color-faded)' }}>
                <span style={{ width: 5, height: 5, borderRadius: 5, background: 'currentColor' }} />
                {trashCount}
                개
              </div>
            )}
        </div>
      </div>
    </div>
  )
}

// ── bucket reorder drop gap (shows the red insertion line) ───────────────────-
// Sits between sibling bucket cards (and at the head/tail of each list). While a
// bucket is being dragged it becomes a drop target: dropping here repositions the
// bucket among `parentId`'s children before `beforeId` (null = append). A
// top-level gap (parentId == null) un-nests a nested bucket — the replacement for
// the removed "최상위로 빼기" rail. Cycle / self-adjacent drops are rejected.
function BucketDropGap({ parentId, beforeId, ops, active }: { parentId: string | null, beforeId: string | null, ops: Ops, active: boolean }) {
  const [hot, setHot] = useState(false)
  const accepts = (): boolean => {
    const it = dnd && toDndItem(dnd)
    if (!it || it.kind !== 'bucket' || !it.bucketId)
      return false
    if (it.bucketId === beforeId)
      return false // gap directly above itself = no-op
    if (parentId != null) {
      const src = findBucket(ops.tree, it.bucketId)
      if (parentId === it.bucketId || (src && subtreeHas(src, parentId)))
        return false // would nest a bucket inside its own subtree
    }
    return true
  }
  return (
    <div
	onDragOver={(e) => {
        if (active && accepts()) {
          e.preventDefault()
          e.stopPropagation()
          setHot(true)
        }
      }}
	onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node))
          setHot(false)
      }}
	onDrop={(e) => {
        if (!active || !accepts())
          return
        e.preventDefault()
        e.stopPropagation()
        const it = dnd && toDndItem(dnd)
        setHot(false)
        if (it && it.bucketId)
          ops.moveBucketTo(it.bucketId, parentId, beforeId)
        dnd = null
      }}
	style={{ height: 14, position: 'relative' }}
    >
      {active && (
        <div
	style={{
            position: 'absolute',
            left: 2,
            right: 2,
            top: '50%',
            transform: 'translateY(-50%)',
            height: hot ? 4 : 2,
            borderRadius: 3,
            background: hot ? 'var(--color-accent)' : 'transparent',
            boxShadow: hot ? '0 0 0 3px color-mix(in srgb, var(--color-accent) 18%, transparent)' : 'none',
            transition: 'height 0.1s, background 0.1s',
          }}
        >
          {hot && <span style={{ position: 'absolute', left: -2, top: '50%', transform: 'translate(-100%, -50%)', width: 7, height: 7, borderRadius: 7, background: 'var(--color-accent)' }} />}
        </div>
      )}
    </div>
  )
}

// ── recursive inline buckets ────────────────────────────────────────────────
// Every stable bucket id owns one disclosure object and its own content subtree.
// Expanded ids live in BucketBoard, so reorder/filter hide-show never resets them;
// hiding a parent keeps descendant bits intact while making them non-interactive.
interface BucketInlineNodeProps {
  bucket: BoardBucket
  depth: number
  expandedIds: Set<string>
  toggleExpanded: (bucketId: string) => void
  shared: SharedProps
}

function BucketInlineNode({ bucket, depth, expandedIds, toggleExpanded, shared }: BucketInlineNodeProps) {
  const expanded = expandedIds.has(bucket.id)
  const accent = crColor(bucket, depth)
  const regionId = `bucket-inline-region-${bucket.id}`
  const feedbackId = `bucket-inline-feedback-${bucket.id}`
  const dropSurface = useBucketDropTarget(bucket, shared.ops, shared)
  const dragging = shared.draggingBucket === bucket.id
  const settling = shared.settlingBucket === bucket.id
  const suppressToggle = useRef(false)
  const feedback = dropSurface.rejectReason ? dropSurface.rejectReason : (dropSurface.received ? `${bucket.name}에 담았어요` : '')
  const state = dragging ? 'dragging' : (settling ? 'drag-settling' : (dropSurface.rejectReason ? 'rejected' : (dropSurface.hot ? 'valid' : (dropSurface.received ? 'received' : (expanded ? 'open' : 'closed')))))

  return (
    <article className="bb-inline-node" data-bucket-inline-node={bucket.id} data-depth={depth}>
      <div className="bb-bucket-object-group" data-state={state} data-dropreject={dropSurface.rejectReason ? 'true' : undefined}>
        <button
	type="button"
	className="bb-bucket-object"
	aria-label={`${bucket.name} 버킷 ${expanded ? '닫기' : '열기'}`}
	aria-expanded={expanded}
	aria-controls={regionId}
	aria-describedby={feedback ? feedbackId : undefined}
	title={dropSurface.rejectReason ?? bucket.name}
	draggable
	onClick={(e) => {
            if (suppressToggle.current) {
              e.preventDefault()
              return
            }
            toggleExpanded(bucket.id)
          }}
	onKeyDown={(e) => {
            if (e.key !== 'Enter' && e.key !== ' ')
              return
            e.preventDefault()
            if (!suppressToggle.current)
              toggleExpanded(bucket.id)
          }}
	onDragStart={(e) => {
            suppressToggle.current = true
            dnd = bucketDrag(bucket.id, bucket.name)
            e.dataTransfer.effectAllowed = 'move'
            shared.setDraggingBucket(bucket.id)
            shared.setDragKind('bucket')
          }}
	onDragEnd={() => {
            dnd = null
            shared.settleBucketDrag(bucket.id)
            shared.setDraggingBucket(null)
            shared.setDropTarget(null)
            shared.setDropReject(null)
            shared.setDragKind(null)
            setTimeout(() => {
              suppressToggle.current = false
            }, 0)
          }}
	onDragOver={dropSurface.onDragOver}
	onDragLeave={dropSurface.onDragLeave}
	onDrop={dropSurface.onDrop}
        >
          <span className="bb-bucket-caret" aria-hidden="true">{expanded ? '▾' : '▸'}</span>
          <span className="bb-bucket-accent" style={{ background: accent }} aria-hidden="true" />
          <span className="bb-bucket-title serif">{bucket.name}</span>
          <span className="bb-bucket-count mono" aria-hidden="true">
            {countAlbums(bucket)}
            장
          </span>
        </button>
        <span id={feedbackId} className="bb-bucket-feedback mono" role="status" aria-live="polite">
          {feedback}
        </span>
      </div>

      <div id={regionId} className="bb-bucket-inline-region" role="region" aria-label={`${bucket.name} 버킷 내용`} hidden={!expanded}>
        <BucketInlineContent
	bucket={bucket}
	depth={depth}
	variant={isSystemBucket(bucket) ? 'system' : 'manual'}
	dropSurface={dropSurface}
	{...shared}
        />
        {bucket.children.length > 0 && (
          <div className="bb-bucket-children">
            <BucketInlineList items={bucket.children} parentId={bucket.id} depth={depth + 1} expandedIds={expandedIds} toggleExpanded={toggleExpanded} shared={shared} />
          </div>
        )}
      </div>
    </article>
  )
}

function BucketInlineList({ items, parentId, depth, expandedIds, toggleExpanded, shared }: { items: BoardBucket[], parentId: string | null, depth: number, expandedIds: Set<string>, toggleExpanded: (bucketId: string) => void, shared: SharedProps }) {
  const active = shared.dragKind === 'bucket'
  return (
    <div className="bb-inline-list" aria-label={depth === 0 ? '버킷 목록' : undefined}>
      {items.map(b => (
        <div key={b.id}>
          <BucketDropGap parentId={parentId} beforeId={b.id} ops={shared.ops} active={active} />
          <BucketInlineNode bucket={b} depth={depth} expandedIds={expandedIds} toggleExpanded={toggleExpanded} shared={shared} />
        </div>
      ))}
      <BucketDropGap parentId={parentId} beforeId={null} ops={shared.ops} active={active} />
    </div>
  )
}

// ── trash drawer (recoverable albums) ────────────────────────────────────────
interface TrashEntry { tid: string, album: BoardAlbum, fromBucketId: string, fromName: string }

function readTrash(identity: string): TrashEntry[] {
  const own = readSeed<TrashEntry[]>(TRASH_KEY_PREFIX + identity) ?? []
  const legacy = identity === ANONYMOUS_IDENTITY ? null : readSeed<TrashEntry[]>(LEGACY_TRASH_KEY)
  if (legacy == null)
    return own
  // One-time move to whoever is signed in.
  const merged = [...own, ...legacy]
  try {
    localStorage.setItem(TRASH_KEY_PREFIX + identity, JSON.stringify(merged))
    localStorage.removeItem(LEGACY_TRASH_KEY)
  }
  catch { /* storage full → the old key stays for the next try */ }
  return merged
}

export function TrashDrawer({ trash, onRestore, onPurge, onEmpty, onClose }: { trash: TrashEntry[], onRestore: (tid: string) => void, onPurge: (tid: string) => void, onEmpty: () => void, onClose: () => void }) {
  const drawerRef = useRef<HTMLElement>(null)
  useDismissable(true, onClose, drawerRef, { lockScroll: true })
  return (
    <div className="scrim" onClick={onClose} role="presentation">
      <aside ref={drawerRef} className="slideover" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="휴지통">
        <button type="button" className="iconbtn" onClick={onClose} aria-label="닫기" style={{ position: 'absolute', top: 16, right: 16, width: 30, height: 30, borderColor: 'var(--color-border-soft)' }}>✕</button>
        <div className="kicker" style={{ marginBottom: 6 }}>휴지통</div>
        <h2 className="serif" style={{ fontSize: 24, fontWeight: 500 }}>
          {trash.length}
          개
        </h2>
        <p className="serif italic" style={{ color: 'var(--color-subtle)', fontSize: 14, marginTop: 6, marginBottom: 22 }}>이 기기에만 보관돼요. 비우면 되돌릴 수 없어요.</p>

        {trash.length === 0 && (
          <div className="mono" style={{ fontSize: 'var(--text-xs)', color: 'var(--color-faded)', border: '1px dashed var(--color-border)', borderRadius: 6, padding: 28, textAlign: 'center' }}>비어 있어요</div>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {trash.map(t => (
            <div key={t.tid} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 12px', background: 'var(--color-paper)', border: '1px solid var(--color-border-soft)', borderRadius: 6 }}>
              <div style={{ flex: '0 0 42px', width: 42 }}><AlbumArt url={t.album.cover} label={t.album.title} /></div>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="serif" style={{ fontSize: 14, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{t.album.title}</div>
                <div className="meta" style={{ textTransform: 'none', letterSpacing: 0, marginTop: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {t.album.artist}
                  {t.fromName ? ` · ${t.fromName}에서` : ''}
                </div>
              </div>
              <button type="button" className="chip" onClick={() => onRestore(t.tid)}>복원</button>
              <button type="button" className="iconbtn danger" title="완전 삭제" onClick={() => onPurge(t.tid)}>✕</button>
            </div>
          ))}
        </div>

        {trash.length > 0 && (
          <button type="button" className="btn" onClick={onEmpty} style={{ width: '100%', marginTop: 18, color: 'var(--color-accent)', borderColor: 'var(--color-accent)' }}>휴지통 비우기</button>
        )}
      </aside>
    </div>
  )
}

// ── action sheet (touch fallback) ────────────────────────────────────────────
// A small bottom sheet of labeled actions, portaled to <body> like TrashDock.
// Replaces drag-and-drop on touch devices (where onDragStart never fires). Each
// row's onClick runs the SAME ops the drop handlers call. Dismissable on
// backdrop tap / ESC.
// ── board ────────────────────────────────────────────────────────────────---
// Stable empty id-set: passed to useResearchStatusMap when the bucket tab is
// hidden so the hook clears its map + stops polling without thrashing the memo.
const NO_RESEARCH_IDS: string[] = []

export function BucketBoard({ isOwner, onOpen, reviews, active = true }: { isOwner: boolean, onOpen: (t: DetailTarget) => void, reviews: MemberReview[], active?: boolean }) {
  // Seed both from localStorage so the board paints immediately on mount and
  // only the (background) revalidation is async — no "불러오는 중…" flash, no
  // disappear-then-reappear when returning to the tab. Stale by design; the
  // mount effects below overwrite with the canonical server data (SWR).
  // FEAT-pocket-buckit-workspace Step B — the tree lives in the SHARED bucketStore so the
  // board, the layout tray, and the library are one source of truth (a mutation in one is
  // seen by the others instantly, no refetch). `setTree` is a drop-in shim writing the
  // store, so every existing call site is unchanged.
  const storeSnap = useBucketStore()
  const tree = storeSnap.tree
  const setTree = useCallback<Dispatch<SetStateAction<BoardBucket[] | null>>>((updater) => {
    const prev = bucketStore.getTree()
    const next = typeof updater === 'function' ? updater(prev) : updater
    if (next)
      bucketStore.setTree(next)
  }, [])
  // SEC-member-listening-data-boundary Step 1. The 최근 들은 앨범 strip reads
  // `GET /api/library/recently-listened`, an owner-global table with no user
  // column, so for a non-owner it was the OWNER's albums. Gating the FETCH alone
  // would not have been enough: this strip seeds from a localStorage cache, so a
  // member who had already loaded the board would keep painting the owner's
  // albums from their own browser indefinitely after the server closed. The seed
  // is therefore refused AND the stale cache is dropped below.
  const [recent, setRecent] = useState<BoardAlbum[] | null>(() => (isOwner ? readSeed<BoardAlbum[]>(RECENT_KEY) : []))
  // FEAT-rating-smart-collections Step 4 — 평가전 tile contents. Not part of
  // `tree`/bucketStore on purpose: planned_ratings is its own table (Option B),
  // never a review_buckets row.
  const [plannedRatings, setPlannedRatings] = useState<PlannedRating[]>([])
  // FEAT-album-rerating — 다시 들어볼 앨범 tile contents, same reasoning.
  const [reratings, setReratings] = useState<MyRerating[]>([])
  // Read inside the ENT_ALBUM_STATE_CHANGED handler, which is registered once —
  // a ref keeps it from closing over the first render's empty list.
  const reratingsRef = useRef<MyRerating[]>([])
  useEffect(() => {
    reratingsRef.current = reratings
  }, [reratings])
  const [error, setError] = useState(false)
  const [addingTo, setAddingTo] = useState<{ id: string, name: string, type: string } | null>(null)
  // FEAT-my-buckit-artist: a transient board-level toast for the source-expansion
  // feedback ("참여 아티스트 N명 담음 · M명 중복"). Auto-clears after a few seconds.
  // FEAT-playback-bucket-player Step 6b: the toast gained an optional Undo, because
  // ▶ now REPLACES the playback queue. Every existing `setFlash('…')` call keeps its
  // one-argument shape — the second argument defaults to no button — so this is a
  // widening, not a rewrite of seventeen call sites.
  const [flash, setFlashState] = useState<{ label: string, undo: (() => void) | null } | null>(null)
  const setFlash = useCallback((label: string | null, undo: (() => void) | null = null) => {
    setFlashState(label == null ? null : { label, undo })
  }, [])
  useEffect(() => {
    if (!flash)
      return
    const t = setTimeout(() => setFlashState(null), 4000)
    return () => clearTimeout(t)
  }, [flash])
  // FEAT-my-buckit-artist Step 4: the board-level type filter ('all'|'general'|
  // 'artist') and the ＋버킷 create-type menu (General / Artist).
  const [boardType, setBoardType] = useState<'all' | 'general' | 'artist'>('all')
  const [createMenuOpen, setCreateMenuOpen] = useState(false)
  const createMenuRef = useRef<HTMLDivElement>(null)
  useDismissable(createMenuOpen, () => setCreateMenuOpen(false), createMenuRef)

  // Per-bucket sort/group/filter (FEAT-bucket-organize). bucketId → BucketView,
  // seeded from + mirrored to localStorage so each bucket's view survives reload;
  // never touches server `position`. The selected detail reads/writes its entry.
  const [bucketViews, setBucketViews] = useState<Record<string, BucketView>>(() => readBucketViews())
  useEffect(() => {
    try {
      localStorage.setItem(VIEW_KEY, JSON.stringify(bucketViews))
    }
    catch { /* ignore */ }
  }, [bucketViews])

  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const [dropReject, setDropReject] = useState<{ id: string, reason: string } | null>(null)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [draggingBucket, setDraggingBucket] = useState<string | null>(null)
  const [settlingBucket, setSettlingBucket] = useState<string | null>(null)
  const settlingBucketTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const draggingBucketRef = useRef<string | null>(null)
  useEffect(() => {
    draggingBucketRef.current = draggingBucket
  }, [draggingBucket])
  const settleBucketDrag = useCallback((id: string) => {
    if (settlingBucketTimer.current)
      clearTimeout(settlingBucketTimer.current)
    setSettlingBucket(id)
    settlingBucketTimer.current = setTimeout(() => {
      setSettlingBucket(null)
      settlingBucketTimer.current = null
    }, 180)
  }, [])
  useEffect(() => () => {
    if (settlingBucketTimer.current)
      clearTimeout(settlingBucketTimer.current)
  }, [])
  const [dragKind, setDragKind] = useState<DragKind>(null)
  // FEAT-inline-bucket-object-expand Step 1 — disclosure state is in-memory only.
  // A stable id Set lets several buckets stay open and survives reorder/filtering;
  // it intentionally has no storage, URL, history, or API synchronization.
  const [expandedBucketIds, setExpandedBucketIds] = useState<Set<string>>(() => new Set())
  const toggleExpanded = useCallback((bucketId: string) => {
    setExpandedBucketIds((prev) => {
      const next = new Set(prev)
      if (next.has(bucketId))
        next.delete(bucketId)
      else next.add(bucketId)
      return next
    })
  }, [])

  // Auto-scroll the page while a drag is in flight and the pointer nears the top or
  // bottom edge of the viewport — otherwise you can't reach buckets off-screen mid-
  // drag (HTML5 DnD suppresses normal wheel/scroll). Speed ramps with edge proximity.
  useEffect(() => {
    if (draggingId == null && draggingBucket == null)
      return
    const EDGE = 96 // px band at top/bottom that triggers scroll
    const MAX = 24 // px per frame at the very edge
    let vy = 0
    let raf = 0
    const onMove = (e: DragEvent) => {
      const y = e.clientY
      const h = window.innerHeight
      if (y < EDGE)
        vy = -Math.ceil(((EDGE - y) / EDGE) * MAX)
      else if (y > h - EDGE)
        vy = Math.ceil(((y - (h - EDGE)) / EDGE) * MAX)
      else
        vy = 0
    }
    const tick = () => {
      if (vy !== 0)
        window.scrollBy(0, vy)
      raf = requestAnimationFrame(tick)
    }
    window.addEventListener('dragover', onMove)
    raf = requestAnimationFrame(tick)
    return () => {
      window.removeEventListener('dragover', onMove)
      cancelAnimationFrame(raf)
    }
  }, [draggingId, draggingBucket])

  // Safety net: always clear the drag state when ANY drag ends — even one that
  // ends without a drop (released outside a target / Escape). The per-op endDrag
  // below covers the case where a card drop handler stopPropagation()'d the
  // event AND the dragged item's original DOM node unmounted (cross-bucket move),
  // so neither this document `drop` nor the item's own `dragend` fires; without
  // both, a moved item would stay stuck at the 0.45 drag opacity.
  useEffect(() => {
    const reset = () => {
      if (draggingBucketRef.current)
        settleBucketDrag(draggingBucketRef.current)
      setDraggingId(null)
      setDraggingBucket(null)
      setDragKind(null)
      setDropTarget(null)
      setDropReject(null)
      dnd = null
    }
    document.addEventListener('drop', reset)
    document.addEventListener('dragend', reset)
    return () => {
      document.removeEventListener('drop', reset)
      document.removeEventListener('dragend', reset)
    }
  }, [settleBucketDrag])
  // The entries and their account travel together, so a save can never put one account's
  // trash under another's key.
  const [trashState, setTrashState] = useState(() => ({ identity: getAuthIdentity(), entries: readTrash(getAuthIdentity()) }))
  const trash = trashState.entries
  const setTrash = useCallback((update: (prev: TrashEntry[]) => TrashEntry[]) => {
    setTrashState(s => ({ ...s, entries: update(s.entries) }))
  }, [])
  useEffect(() => subscribeAuthIdentity(identity => setTrashState({ identity, entries: readTrash(identity) })), [])
  const restoringTrash = useRef<Set<string>>(new Set())
  const [trashOpen, setTrashOpen] = useState(false)
  // FEAT-my-buckit — a transient 'NEW' dot on items that just entered a bucket via
  // a genuine drag (copy-in or cross-bucket move-in; NOT a same-bucket reorder).
  // In-memory only — no backend, no localStorage. Each id self-clears after 8s, or
  // ALL clear when the Pocket tray collapses (whichever first), via the pb:closed
  // window event from the tray island (the board can't read the tray's open state
  // cross-island). Functional setState throughout; timers cleared on unmount.
  const [newItemIds, setNewItemIds] = useState<Set<string>>(() => new Set())
  const newTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())
  // FEAT-pocket-buckit-viewers Track A — latest ops/tree for the reverse-DnD listener.
  const opsRef = useRef<Ops | null>(null)
  // BUG-20: temp ids (copyAlbum's optimistic tile) trashed before their
  // addBucketItem POST resolves — trashAlbum can't DELETE a row that doesn't
  // exist yet server-side, so it marks the temp id here instead; copyAlbum's
  // own resolution handler reads this set to clean up the real row once it lands.
  const trashedTempIdsRef = useRef<Set<string>>(new Set())
  const markNew = useCallback((id: string) => {
    setNewItemIds((prev) => {
      const n = new Set(prev)
      n.add(id)
      return n
    })
    const prevT = newTimers.current.get(id)
    if (prevT)
      clearTimeout(prevT)
    const t = setTimeout(() => {
      setNewItemIds((prev) => {
        if (!prev.has(id))
          return prev
        const n = new Set(prev)
        n.delete(id)
        return n
      })
      newTimers.current.delete(id)
    }, 8000)
    newTimers.current.set(id, t)
  }, [])
  // Clear every marker + timer on tray collapse and on unmount.
  useEffect(() => {
    const timers = newTimers.current
    const onClosed = () => {
      setNewItemIds(new Set())
      timers.forEach(clearTimeout)
      timers.clear()
    }
    window.addEventListener(PB_CLOSED_EVENT, onClosed)
    return () => {
      window.removeEventListener(PB_CLOSED_EVENT, onClosed)
      timers.forEach(clearTimeout)
      timers.clear()
    }
  }, [])
  // Mirror the Pocket tray's open state for the 🪣 Pocket toggle's aria-expanded.
  // The tray lives in a separate island (layout.astro) so the board can't read its
  // `open` directly; PocketBuckitInner broadcasts pb:open-state on every transition.
  const [pocketOpen, setPocketOpen] = useState(false)
  useEffect(() => {
    const onOpenState = (e: Event) => {
      const detail = (e as CustomEvent<PbOpenStateDetail>).detail
      if (detail)
        setPocketOpen(detail.open)
    }
    window.addEventListener(PB_OPEN_STATE_EVENT, onOpenState)
    return () => window.removeEventListener(PB_OPEN_STATE_EVENT, onOpenState)
  }, [])
  // FEAT-my-buckit-artist Step 6 — Pocket-open DnD into visible buckets. A drag
  // started on a tray drawer item (separate island) hands its payload over via a
  // synchronous window event so the board's module-level `dnd` is populated before
  // the first board `dragover` reads it. The payload mirrors AlbumChip's member-drag
  // shape, so canAcceptAlbumDrag / acceptCol / the bucket onDrop routing (move into a
  // General bucket, expand-source into an Artist bucket) are all reused unchanged.
  // `dragend` (drop OR cancel) always fires → `dnd` is cleared even on a missed drop.
  useEffect(() => {
    const onDndStart = (e: Event) => {
      // Step 3: the tray now hands over the shared payload verbatim — no re-hydration
      // step, so there is no second place for the two islands' shapes to drift apart.
      const d = (e as CustomEvent<DragPayload>).detail
      if (d)
        dnd = d
    }
    const onDndEnd = () => {
      dnd = null
    }
    window.addEventListener(PB_DND_START_EVENT, onDndStart)
    window.addEventListener(PB_DND_END_EVENT, onDndEnd)
    return () => {
      window.removeEventListener(PB_DND_START_EVENT, onDndStart)
      window.removeEventListener(PB_DND_END_EVENT, onDndEnd)
    }
  }, [])
  // FEAT-pocket-buckit-viewers Track A — REVERSE of Step 6: a board member dropped on a
  // Pocket target (tray chip / open drawer). The Pocket island can't run the board's
  // ops, so it hands the chosen target bucket back here; the board still holds the live
  // `dnd` (HTML5 `dragend` fires AFTER `drop`), so routeAlbumDrop applies the exact
  // add/move/expand semantics of a board-card drop. opsRef keeps the latest tree+ops
  // without re-subscribing the listener each render.
  useEffect(() => {
    const onBoardDrop = (e: Event) => {
      const d = (e as CustomEvent<PbBoardDropDetail>).detail
      const it = dnd && toDndItem(dnd)
      const ops = opsRef.current
      if (!d || !it || !ops)
        return
      const target = findBucket(ops.tree, d.targetBucketId)
      if (target)
        routeAlbumDrop(target, it, ops)
      dnd = null
    }
    window.addEventListener(PB_BOARD_DROP_EVENT, onBoardDrop)
    return () => window.removeEventListener(PB_BOARD_DROP_EVENT, onBoardDrop)
  }, [])
  const [pendingBucketDelete, setPendingBucketDelete] = useState<{ id: string, name: string } | null>(null)
  // Touch fallback (coarse pointers): the single open album / bucket action
  // sheet, and a pending bucket-picker spawned from a sheet (carries the chosen
  // op to run once a target bucket is tapped). Drag is unaffected by all three.
  const [albumSheet, setAlbumSheet] = useState<AlbumSheet | null>(null)
  const [bucketSheet, setBucketSheet] = useState<BoardBucket | null>(null)
  const [picker, setPicker] = useState<{ title: string, skip?: (b: BoardBucket) => boolean, allowRoot?: boolean, onPick: (bucketId: string | null) => void } | null>(null)
  const confirmModalRef = useRef<HTMLDivElement>(null)
  useDismissable(!!pendingBucketDelete, () => setPendingBucketDelete(null), confirmModalRef, { lockScroll: true })

  // ARCH-bucket-album-modal-unification Step 1 — album_id → a rating written
  // from inside the unified modal since mount, overriding the `reviews`-derived
  // base map below so the tile score badge updates live without a refetch. null
  // means "cleared" (removes the base map's entry too); see ENT_ALBUM_STATE_CHANGED
  // listener below.
  const [ratingOverrides, setRatingOverrides] = useState<Map<string, number | null>>(new Map())
  // The owner's public rating feed — display data only, for the 평가한 앨범 tile.
  const [ownRatings, setOwnRatings] = useState<MemberRating[]>([])

  // album_id → the member's own star rating (0–5). Feeds the rated-bucket chips
  // without any extra fetch (reviews are already server-built into props), then
  // layers any live overrides on top.
  const ratings = useMemo(() => {
    const m = new Map<string, number>()
    for (const r of reviews) {
      if (r.rating == null)
        continue
      for (const id of r.albumIds) {
        if (!m.has(id))
          m.set(id, r.rating)
      }
    }
    for (const [id, v] of ratingOverrides) {
      if (v == null)
        m.delete(id)
      else m.set(id, v)
    }
    return m
  }, [reviews, ratingOverrides])

  // FEAT-rating-smart-collections Step 4 — display-data fallback for a rated
  // album that isn't in any bucket in `tree` (findAlbumByAlbumId misses it).
  // `reviews` carries title/cover for every rating on a non-owner profile (it
  // IS the public rating feed, mapped 1:1) and for the owner's posted ratings;
  // `ownRatings` covers the owner's ratings with no post and no bucket.
  const reviewsAlbumLookup = useMemo(() => {
    const m = new Map<string, { title: string, artist: string, cover: string | null }>()
    for (const r of reviews) {
      for (const id of r.albumIds) {
        if (!m.has(id))
          m.set(id, { title: r.album, artist: r.artist, cover: r.cover ?? null })
      }
    }
    for (const r of ownRatings) {
      if (!m.has(r.album_id))
        m.set(r.album_id, { title: r.album_title, artist: r.artist_name ?? '—', cover: r.album_cover_url ?? null })
    }
    return m
  }, [reviews, ownRatings])

  // 평가완료 tile — every rated album (`ratings`, already the correct live set:
  // reviews-derived base + fetchMyAlbumStates overrides, see above), display
  // data resolved from wherever it already lives on the board. Pure read, no
  // new storage — the RFC's "평가완료 is a filter, not a bucket" promise.
  const ratedTileAlbums = useMemo(() => {
    const out: BoardAlbum[] = []
    for (const albumId of ratings.keys()) {
      const fromTree = tree ? findAlbumByAlbumId(tree, albumId) : null
      const fromRecent = recent?.find(a => a.albumId === albumId) ?? null
      const fromReviews = reviewsAlbumLookup.get(albumId)
      out.push({
        itemId: `rated:${albumId}`,
        itemType: 'album',
        albumId,
        trackId: null,
        reviewTargetId: null,
        artistId: fromTree?.artistId ?? fromRecent?.artistId ?? null,
        title: fromTree?.title ?? fromRecent?.title ?? fromReviews?.title ?? '앨범',
        artist: fromTree?.artist ?? fromRecent?.artist ?? fromReviews?.artist ?? '—',
        cover: fromTree?.cover ?? fromRecent?.cover ?? fromReviews?.cover ?? null,
        year: fromTree?.year ?? fromRecent?.year ?? null,
        alreadyReviewed: fromTree?.alreadyReviewed ?? false,
        postId: null,
        researchSelected: false,
      })
    }
    return out
  }, [ratings, tree, recent, reviewsAlbumLookup])

  // 평가전 tile — `planned_ratings` (Option B), its own table. The API already
  // joins album display data (mirrors /review-candidates' own shape), so no
  // board-lookup fallback is needed here.
  const plannedTileAlbums = useMemo<BoardAlbum[]>(() => plannedRatings.map(p => ({
    itemId: `planned:${p.album_id}`,
    itemType: 'album',
    albumId: p.album_id,
    trackId: null,
    reviewTargetId: null,
    artistId: p.artist_id ?? null,
    title: p.album_title,
    artist: p.artist_name ?? '—',
    cover: p.album_cover_url ?? null,
    year: null,
    alreadyReviewed: false,
    postId: null,
    researchSelected: false,
  })), [plannedRatings])

  // 다시 들어볼 앨범 tile — `pending_reratings`. The API joins album display data
  // like the other two, so no board lookup is needed.
  const rerateTileAlbums = useMemo<BoardAlbum[]>(() => reratings.map(r => ({
    itemId: `rerate:${r.album_id}`,
    itemType: 'album',
    albumId: r.album_id,
    trackId: null,
    reviewTargetId: null,
    artistId: r.artist_id ?? null,
    title: r.album_title,
    artist: r.artist_name ?? '—',
    cover: r.album_cover_url ?? null,
    year: null,
    alreadyReviewed: false,
    postId: null,
    researchSelected: false,
  })), [reratings])

  const openRatedDrop = (albumId: string) => {
    const fromTree = tree ? findAlbumByAlbumId(tree, albumId) : null
    const fromRecent = recent?.find(a => a.albumId === albumId) ?? null
    const fromReviews = reviewsAlbumLookup.get(albumId)
    // The album's own bucket row, so the window can show and save its memo. Without one
    // (or while a copy is still being added) the window hides the memo.
    const row = tree ? findAlbumByAlbumId(tree.filter(isManualAddTarget), albumId) : null
    const rowBucket = tree && row && !row.itemId.startsWith('temp:') ? findBucketByItemId(tree, row.itemId) : null
    onOpen({
      album: fromTree?.title ?? fromRecent?.title ?? fromReviews?.title ?? '앨범',
      artist: fromTree?.artist ?? fromRecent?.artist ?? fromReviews?.artist,
      real: true,
      albumId,
      cover: fromTree?.cover ?? fromRecent?.cover ?? fromReviews?.cover ?? null,
      year: fromTree?.year ?? fromRecent?.year ?? null,
      writable: true,
      bucketId: rowBucket?.id ?? RATING_DONE_ID,
      itemId: rowBucket && row ? row.itemId : `rated:${albumId}`,
      note: (rowBucket && row?.note) ?? null,
      prepTonight: (rowBucket && row?.prepTonight) ?? false,
    })
  }

  /**
   * Drop onto 다시 들어볼 앨범 = withdraw that album's 평가 and start a 재평가.
   *
   * An unrated album is REFUSED rather than silently added: there is no 평가 to
   * withdraw, so a row here would be a 재평가 that can never be completed or
   * cancelled back to anything. The server says 409; this surfaces it as the one
   * message a member can act on.
   */
  const startRerateDrop = async (albumId: string) => {
    if (reratings.some(r => r.album_id === albumId))
      return
    const result = await startRerating(albumId)
    if (result === 'ok') {
      // Every surface showing the star has to drop it, this board included.
      notifyAlbumStateChanged({ albumId, rating: null })
      setReratings(await fetchMyReratings())
      setFlash('별점을 지웠어요. 다시 듣고 평가해 주세요.')
      return
    }
    setFlash(result === 'conflict' ? '아직 평가하지 않은 앨범이에요' : '재평가를 시작하지 못했어요')
  }

  const markRatedPlanned = async (albumId: string) => {
    if (plannedRatings.some(p => p.album_id === albumId))
      return
    const ok = await markPlannedRating(albumId)
    if (ok)
      setPlannedRatings(await fetchMyPlannedRatings())
  }

  const unmarkRatedPlanned = async (albumId: string) => {
    if (await unmarkPlannedRating(albumId))
      setPlannedRatings(prev => prev.filter(p => p.album_id !== albumId))
    else
      setFlash('빼지 못했어요. 다시 시도해 주세요.')
  }

  // Split the special spotify_library bucket out of the normal crate tree: it
  // renders as its own section below the recent strip, never inside the grid.
  // (Top-level only — the backend guarantees one such bucket at the root.)
  const libBucket = useMemo(
    () => (tree ?? []).find(b => b.kind === SLIB_KIND) ?? null,
    [tree],
  )
  const normalTree = useMemo(
    () => (tree ?? []).filter(isManualAddTarget),
    [tree],
  )
  // Every album id that shows a research dot — normal buckets AND, since
  // FEAT-spotify-library-autosync, the library bucket (auto-researched). One batched GET /api/research/status poll keeps all the
  // cover dots live; covers fall back to the bucket-payload seed meanwhile. This
  // replaces the per-cover note GET that fired album-count concurrent requests on
  // mount and throttled the Lambda → 503s ("조사 안 됨" until refresh).
  const researchAlbumIds = useMemo(() => {
    const ids: string[] = []
    visit(normalTree, b => b.albums.forEach((a) => {
 if (a.albumId)
ids.push(a.albumId)
}))
    for (const a of libBucket?.albums ?? []) {
      if (a.albumId)
        ids.push(a.albumId)
    }
    return ids
  }, [normalTree, libBucket])
  // Pause the 4s research-status self-poll while this dashboard tab is hidden
  // (SelfDashboard keeps the board mounted). An empty id-set clears the map and
  // stops the poll; it re-arms with a fresh tick when the tab becomes active.
  const researchStatus = useResearchStatusMap(active && isOwner ? researchAlbumIds : NO_RESEARCH_IDS)

  // Load the real tree on mount via the shared store (SWR: reuses the cache the tray may
  // already have filled — often zero extra fetches on the member dashboard). Store load errors sync
  // into the local error flag.
  useEffect(() => {
    void bucketStore.ensureFresh()
  }, [])
  useEffect(() => {
    if (storeSnap.error)
      setError(true)
  }, [storeSnap.error])

  // Load the pinned 최근 들은 앨범 strip — same worker-fed cache the overview uses
  // (GET /api/library/recently-listened, no synchronous Spotify call, rule #9).
  useEffect(() => {
    if (!isOwner) {
      // Evict the pre-gate cache written while this read was ungated.
      try {
        localStorage.removeItem(RECENT_KEY)
      }
      catch { /* ignore */ }
      setRecent([])
      return
    }
    let alive = true
    listRecentlyListened()
      .then((r) => {
        if (!alive)
          return
        const mapped: BoardAlbum[] = r.items.map(it => ({
          itemId: `recent:${it.album_id}`,
          itemType: 'album',
          albumId: it.album_id,
          trackId: null,
          reviewTargetId: null,
          artistId: null,
          title: it.album?.title ?? '제목 미상',
          artist: (it.album?.artist_names ?? []).join(', ') || '—',
          cover: it.album?.cover_url ?? null,
          year: it.album?.release_date ? Number(String(it.album.release_date).slice(0, 4)) || null : null,
          alreadyReviewed: false,
          postId: null,
          researchSelected: false,
        }))
        setRecent(mapped)
        try {
          localStorage.setItem(RECENT_KEY, JSON.stringify(mapped))
        }
        catch { /* ignore */ }
      })
      // Keep the cached seed on a transient failure instead of blanking the
      // strip; only fall back to empty when there was nothing cached.
      .catch(() => alive && setRecent(prev => prev ?? []))
    return () => {
      alive = false
    }
  }, [isOwner])

  useEffect(() => {
    let alive = true
    fetchMyPlannedRatings().then(rows => alive && setPlannedRatings(rows))
    fetchMyReratings().then(rows => alive && setReratings(rows))
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    try {
      localStorage.setItem(TRASH_KEY_PREFIX + trashState.identity, JSON.stringify(trashState.entries))
    }
    catch { /* ignore */ }
  }, [trashState])

  async function refresh() {
    await bucketStore.ensureFresh(true)
  }

  function finishStructuralMutation(endMutation: () => void, request: Promise<unknown>): Promise<boolean> {
    return request.then(
      () => {
        endMutation()
        return true
      },
      () => {
        endMutation()
        void refresh()
        return false
      },
    )
  }

  // FEAT-spotify-library-sync — the special bucket's sync surface (state banners,
  // per-album badge map, listened-album hint, manual-sync poll) lives in a
  // dedicated hook (REFACTOR Step 4b). It repaints the board via `refresh` once a
  // real sync advances last_synced_at.
  const { libState, libAlbumMap, listenedAlbumIds, syncing, runLibrarySync } = useSpotifyLibrary(refresh, isOwner, active)

  // FEAT-album-review-authoring Step 1 — my private "평론 쓸 것" marks.
  //
  // One read for the whole board (GET /api/me/album-states), not one per cover.
  // The mark also lives on the album window, which is a SEPARATE React root, so
  // the board re-syncs from that window's confirmed-change event rather than
  // trying to share state across the island boundary.
  const [markedAlbumIds, setMarkedAlbumIds] = useState<Set<string>>(new Set())

  useEffect(() => {
    let alive = true
    fetchMyAlbumStates().then((states) => {
      if (!alive)
        return
      setMarkedAlbumIds(new Set(states.filter(st => st.review_candidate).map(st => st.album_id)))
      // `reviews` holds only the owner's published 평론, so their star-only ratings come
      // from here. An override already set is a newer write than this read.
      const rated = states.filter(st => st.rating != null)
      setRatingOverrides(prev => new Map([...rated.map(st => [st.album_id, st.rating!] as const), ...prev]))
      // …and the states carry no title or cover; the public feed does.
      if (isOwner && rated.length > 0)
        fetchMemberProfile(OWNER_HANDLE).then(p => alive && setOwnRatings(p?.reviews ?? [])).catch(() => {})
    })
    const onChanged = (e: Event) => {
      const d = (e as CustomEvent<AlbumStateChangedDetail>).detail
      if (!d?.albumId)
        return
      // Undefined = the writer did not touch the mark (a 재평가 start/cancel);
      // treating that as false would silently unmark 평론 쓸 것.
      if (d.reviewCandidate !== undefined) {
        setMarkedAlbumIds((prev) => {
          const next = new Set(prev)
          if (d.reviewCandidate)
            next.add(d.albumId)
          else next.delete(d.albumId)
          return next
        })
      }
      if (d.rating !== undefined) {
        setRatingOverrides((prev) => {
          const next = new Map(prev)
          next.set(d.albumId, d.rating ?? null)
          return next
        })
        // FEAT-album-rerating: a star landing anywhere ENDS that album's 재평가
        // server-side, so the 다시 들어볼 앨범 tile has to re-read. Re-reading
        // rather than removing the row locally on purpose — the server owns when
        // a 재평가 ends (a cleared star, for instance, ends nothing), and this
        // tile must never invent a different answer.
        if (reratingsRef.current.some(r => r.album_id === d.albumId))
          fetchMyReratings().then(rows => alive && setReratings(rows))
      }
    }
    window.addEventListener(ENT_ALBUM_STATE_CHANGED, onChanged)
    return () => {
      alive = false
      window.removeEventListener(ENT_ALBUM_STATE_CHANGED, onChanged)
    }
  }, [])

  /**
   * Flip the mark from a cover. Optimistic: the point of this affordance is that
   * it costs nothing mid-organize, so the cover must not wait on a round trip.
   * A failed write rolls the cover back rather than leaving a mark the server
   * never stored.
   */
  function toggleMark(albumId: string) {
    const next = !markedAlbumIds.has(albumId)
    setMarkedAlbumIds((prev) => {
      const s2 = new Set(prev)
      if (next)
        s2.add(albumId)
      else s2.delete(albumId)
      return s2
    })
    // Partial write — no rating key, so a mark can never disturb a 평가.
    putMyAlbumState(albumId, { review_candidate: next })
      .then(() => notifyAlbumStateChanged({ albumId, reviewCandidate: next }))
      .catch(() => {
        setMarkedAlbumIds((prev) => {
          const s2 = new Set(prev)
          if (next)
            s2.delete(albumId)
          else s2.add(albumId)
          return s2
        })
        setFlash('표시를 바꾸지 못했어요.')
      })
  }

  // Clear all drag state the instant a drop completes its op. Needed in addition
  // to the document-level reset above because card drop handlers stopPropagation
  // (so the document `drop` never fires) and a moved item's original node unmounts
  // before its own `dragend` — either of which would leave it stuck at 0.45.
  function endDrag() {
    if (draggingBucketRef.current)
      settleBucketDrag(draggingBucketRef.current)
    setDraggingId(null)
    setDraggingBucket(null)
    setDragKind(null)
    setDropTarget(null)
    setDropReject(null)
    dnd = null
  }

  const ops: Ops = {
    tree: tree ?? [],
    // Owner-only (Step 4): a member gets no mark pill on their tiles.
    toggleMark: isOwner ? toggleMark : undefined,
    // Copy a 최근 들은 앨범 tile into a real bucket. Optimistic: splice a temp
    // tile in on drop so it appears instantly, then reconcile with the server —
    // swap temp → canonical item on success, drop temp on 409 (already there) /
    // failure. Previously this awaited the round-trip before painting (~200–
    // 500ms lag), which read as "버킷 반영이 느리다".
    copyAlbum(albumId, toBucketId) {
      endDrag()
      if (tree == null)
        return Promise.resolve(false)
      const tempId = `temp:${Date.now()}:${albumId}`
      const src = recent?.find(a => a.albumId === albumId) ?? findAlbumByAlbumId(tree, albumId)
      setTree((prev) => {
        if (prev == null)
          return prev
        const t = clone(prev)
        const dst = findBucket(t, toBucketId)
        if (dst && !dst.albums.some(a => a.albumId === albumId)) {
          dst.albums.push({
            itemId: tempId,
            itemType: 'album',
            albumId,
            trackId: null,
            reviewTargetId: null,
            artistId: null,
            title: src?.title ?? '…',
            artist: src?.artist ?? '',
            cover: src?.cover ?? null,
            year: src?.year ?? null,
            alreadyReviewed: src?.alreadyReviewed ?? false,
            postId: src?.postId ?? null,
            researchSelected: false,
          })
        }
        return t
      })
      return api.addBucketItem(toBucketId, albumId)
        .then(({ item, conflict }) => {
          // BUG-20: the tile was already trashed (and spliced from `tree`) while
          // this add was in flight — don't re-insert it, and if the server did
          // create a real row, delete it too so the trash decision actually
          // sticks server-side instead of silently resurrecting on refresh.
          if (trashedTempIdsRef.current.delete(tempId)) {
            if (!conflict && item)
              api.deleteBucketItem(toBucketId, item.itemId).catch(() => void refresh())
            return false
          }
          setTree((prev) => {
            if (prev == null)
              return prev
            const t = clone(prev)
            // Look up the temp tile by id across the whole tree, not just toBucketId
            // (the closure's original destination) — insertAlbum may have moved it
            // to a different bucket while this add was still in flight (BUG-21).
            const dst = findBucketByItemId(t, tempId)
            if (!dst)
              return t
            const i = dst.albums.findIndex(a => a.itemId === tempId)
            if (i < 0)
              return t
            if (conflict || !item) {
              dst.albums.splice(i, 1) // already present elsewhere / no row → drop the temp
            }
            else {
              dst.albums[i] = item // promote temp → canonical (real itemId, wherever it now sits)
            }
            return t
          })
          if (!conflict && item)
            markNew(item.itemId) // tag the FINAL server id; hoisted out of the updater (keep setState updaters pure)
          if (conflict)
            setFlash('이미 그 버킷에 있어요')
          return !conflict
        })
        .catch(() => {
          setFlash('담지 못했어요')
          void refresh()
          return false
        })
    },
    // Move/reorder an album, inserting before `beforeItemId` (null = append).
    // Persists via PUT /reorder with the affected bucket(s)' new item order.
    insertAlbum(itemId, fromBucketId, toBucketId, beforeItemId, bakeOrder) {
      endDrag()
      if (tree == null)
        return Promise.resolve(false)
      const t = clone(tree)
      const src = findBucket(t, fromBucketId)
      const dst = findBucket(t, toBucketId)
      if (!src || !dst)
        return Promise.resolve(false)
      // Bake the destination's stored order to its current display order first, so a
      // reorder performed from a sorted/grouped view lands where it looks (the caller
      // then resets that bucket's view to manual). The bake list is the full set, so
      // no album is dropped; ids absent from it (shouldn't happen) sort to the front.
      if (bakeOrder && bakeOrder.length > 0) {
        const rank = new Map(bakeOrder.map((id, i) => [id, i]))
        dst.albums.sort((a, b) => (rank.get(a.itemId) ?? -1) - (rank.get(b.itemId) ?? -1))
      }
      const idx = src.albums.findIndex(a => a.itemId === itemId)
      if (idx < 0)
        return Promise.resolve(false)
      const [moved] = src.albums.splice(idx, 1)
      const bi = beforeItemId ? dst.albums.findIndex(a => a.itemId === beforeItemId) : -1
      if (bi < 0)
        dst.albums.push(moved)
      else
        dst.albums.splice(bi, 0, moved)
      setTree(t)
      // Tag ONLY a genuine cross-bucket move-in. Same-bucket (fromBucketId ===
      // toBucketId) is the reorder path and must NOT get a NEW dot.
      if (fromBucketId !== toBucketId)
        markNew(itemId)
      const payload = fromBucketId === toBucketId ?
        [{ id: toBucketId, item_ids: dst.albums.map(a => a.itemId) }] :
        [{ id: fromBucketId, item_ids: src.albums.map(a => a.itemId) }, { id: toBucketId, item_ids: dst.albums.map(a => a.itemId) }]
      // BUG-20 follow-up: reorder() validates every item_id in the batch up front
      // and 404s the whole request if any is unknown (bucket_service.py reorder()),
      // atomically — no partial write, but the .catch(refresh) below would still
      // snap this drag back to the stale server order. A still-optimistic copy
      // (copyAlbum's temp tile) has no server row yet, so skip persisting while one
      // sits in either affected bucket; it settles into the canonical order on the
      // next reorder in this bucket once the temp id promotes to its real one.
      if (payload.some(b => b.item_ids.some(id => id.startsWith('temp:'))))
        return Promise.resolve(false)
      return api.reorderItems(payload).then(() => true).catch((e) => {
        setFlash(e instanceof api.DuplicateItemError ? '이미 그 버킷에 있어요' : '옮기지 못했어요')
        void refresh()
        return false
      })
    },
    moveBucketInto(bucketId, targetId) {
      endDrag()
      if (tree == null)
        return Promise.resolve(false)
      const src = findBucket(tree, bucketId)
      if (targetId && src && subtreeHas(src, targetId))
        return Promise.resolve(false)
      const optimistic = projectedBucketMove(tree, bucketId, targetId, null)
      if (!optimistic)
        return Promise.resolve(false)
      const endMutation = bucketStore.beginStructuralMutation()
      setTree(optimistic.tree)
      // Don't reconcile with the server snapshot: the optimistic splice already
      // reflects the move, and a whole-tree overwrite would clobber any concurrent
      // optimistic edit (rename/color/add) made during the round-trip (BB-1). Each
      // such edit persists via its own PUT; on error the .catch refreshes/rolls back.
      return finishStructuralMutation(
        endMutation,
        bucketStore.enqueueStructuralMutation(
          async ({ tree: replayTree, commitTree }) => {
            const replayed = projectedBucketMove(replayTree, bucketId, targetId, null)
            if (!replayed)
              return
            const serverTree = await api.moveBucket(bucketId, targetId, replayed.position)
            commitTree(serverTree)
          },
          replayTree => projectedBucketMove(replayTree, bucketId, targetId, null)?.tree ?? replayTree,
        ),
      )
    },
    // Reposition a bucket among `parentId`'s children, before `beforeId` (null =
    // append). Drives both reorder (drop in a sibling gap) and un-nest (drop in a
    // top-level gap, parentId null). Optimistic splice only — no server-snapshot
    // reconcile (see BB-1 note in moveBucketInto).
    moveBucketTo(bucketId, parentId, beforeId) {
      endDrag()
      if (tree == null || bucketId === beforeId)
        return
      const src = findBucket(tree, bucketId)
      if (parentId != null && src && (parentId === bucketId || subtreeHas(src, parentId)))
        return
      const optimistic = projectedBucketMove(tree, bucketId, parentId, beforeId)
      if (!optimistic)
        return
      const endMutation = bucketStore.beginStructuralMutation()
      setTree(optimistic.tree)
      finishStructuralMutation(
        endMutation,
        bucketStore.enqueueStructuralMutation(
          async ({ tree: replayTree, commitTree }) => {
            const replayed = projectedBucketMove(replayTree, bucketId, parentId, beforeId)
            if (!replayed)
              return
            const serverTree = await api.moveBucket(bucketId, parentId, replayed.position)
            commitTree(serverTree)
          },
          replayTree => projectedBucketMove(replayTree, bucketId, parentId, beforeId)?.tree ?? replayTree,
        ),
      )
    },
    addBucket(parentId, type = 'general') {
      if (tree == null)
        return
      const position = parentId ? (findBucket(tree, parentId)?.children.length ?? 0) : tree.length
      const endMutation = bucketStore.beginStructuralMutation()
      finishStructuralMutation(
        endMutation,
        bucketStore.enqueueStructuralMutation(async ({ tree: replayTree, commitTree, reconcileTree }) => {
          const requestPosition = parentId != null ?
            (findBucket(replayTree, parentId)?.children.length ?? position) :
            position
          const created = await api.createBucket(type === 'artist' ? '아티스트 버킷' : '새 버킷', type)
          // Creation and nesting are two server writes. Record the root-level create
          // before attempting move so a failed second call does not erase real state
          // from the replay model used by later queued intents.
          commitTree([...replayTree, created])
          if (parentId == null) {
            setTree(prev => [...(prev ?? []), created])
            return
          }
          // Optimistically nest the new bucket under the parent on the LATEST tree,
          // then persist the parent assignment — but don't overwrite the tree with the
          // server snapshot (would clobber concurrent optimistic edits, BB-1).
          setTree((prev) => {
            if (prev == null)
              return prev
            const t = clone(prev)
            const parent = findBucket(t, parentId)
            if (parent)
              parent.children.push(created)
            return t
          })
          try {
            const serverTree = await api.moveBucket(created.id, parentId, requestPosition)
            commitTree(serverTree)
          }
          catch (error) {
            reconcileTree()
            throw error
          }
        }),
      )
    },
    rename(id, name) {
      if (tree == null)
        return
      const t = clone(tree)
      const b = findBucket(t, id)
      if (b)
        b.name = name
      setTree(t)
      api.renameBucket(id, name).catch(() => void refresh())
    },
    setColor(id, color) {
      if (tree == null)
        return
      const t = clone(tree)
      const b = findBucket(t, id)
      if (b)
        b.color = color
      setTree(t)
      api.setBucketColor(id, color).catch(() => void refresh())
    },
    // FEAT-public-bucket-multiuser Scope A — opt-in public visibility. Optimistic;
    // on failure the .catch refreshes (rolls back). The backend refuses to publish
    // the spotify_library bucket (400) → refresh would restore its real state, but
    // the board hides the toggle for it so that path isn't reachable from the UI.
    setIsPublic(id, isPublic) {
      if (tree == null)
        return
      const t = clone(tree)
      const b = findBucket(t, id)
      if (b)
        b.isPublic = isPublic
      setTree(t)
      api.setBucketIsPublic(id, isPublic).catch(() => void refresh())
    },
    requestAdd(bucketId, bucketName, bucketType) {
      setAddingTo({ id: bucketId, name: bucketName, type: bucketType })
    },
    expandSource(bucketId, source) {
      return api.expandSourceArtists(bucketId, source)
        .then((out) => {
          const added = out.added.length
          const skipped = out.skipped.length
          if (added === 0 && skipped === 0)
            setFlash('참여 아티스트가 없어요')
          else if (added === 0)
            setFlash('이미 담겨 있어요')
          else
            setFlash(`아티스트 ${added}명을 담았어요`)
          // New membership rows aren't echoed individually — reload to render them.
          if (added > 0)
            void refresh()
          return added > 0
        })
        .catch(() => {
          setFlash('아티스트를 담지 못했어요')
          return false
        })
    },
    // FEAT-playback-bucket-player Step 5 — queue ONE track. A copy, not a move: the
    // source row stays in whatever bucket it came from. No 409 path exists (the queue
    // allows duplicates by design, D8), so a repeat drop is a success, not a conflict
    // — the flash says 추가, never 이미 담겨 있어요. The response echoes the new row,
    // so it lands optimistically with no refetch.
    queueTrack(bucketId, trackId) {
      return api.addBucketPlayback(bucketId, trackId)
        .then(({ item }) => {
          if (item) {
            setTree((prev) => {
              if (prev == null)
                return prev
              const t = clone(prev)
              findBucket(t, bucketId)?.albums.push(item)
              return t
            })
          }
          setFlash('대기열에 담았어요')
          // The membership is visible in the shared tree before playback starts.
          // A held session counts as current, so onDropped appends without interrupting.
          void playbackSession.onDropped()
          return true
        })
        .catch(() => {
          setFlash('대기열에 담지 못했어요')
          return false
        })
    },
    addTrack(bucketId, trackId) {
      return api.addBucketTrack(bucketId, trackId)
        .then(({ item, conflict }) => {
          if (item)
            appendAdded(bucketId, item)
          if (conflict)
            setFlash('이미 그 버킷에 있어요')
          return !conflict
        })
        .catch(() => {
          setFlash('담지 못했어요')
          return false
        })
    },
    // Album → its tracks, appended in album order. Unlike queueTrack the N new rows
    // are not echoed individually (the response is an expansion summary), so this one
    // reloads to render the new tail.
    expandAlbumTracks(bucketId, albumId) {
      return api.expandAlbumTracks(bucketId, albumId)
        .then((added) => {
          if (added.length === 0) {
            // A real state, not an error: the album exists but no tracks are synced yet.
            setFlash('이 앨범은 아직 곡 정보가 없어요')
            return false
          }
          setFlash(`${added.length}곡을 대기열에 담았어요`)
          void refresh().then(() => playbackSession.onDropped())
          return true
        })
        .catch(() => {
          setFlash('대기열에 담지 못했어요')
          return false
        })
    },
    // FEAT-album-research-notes — set the bucket's auto-research scope.
    // Optimistic; the backend auto-enqueues note-less (checked) items on the
    // all/selected transition. The cover badges auto-load when mode != 'off' so
    // they pick up the new 'queued' rows on their next poll.
    setResearchMode(bucketId, mode) {
      if (tree == null)
        return
      const t = clone(tree)
      const b = findBucket(t, bucketId)
      if (b)
        b.researchMode = mode
      setTree(t)
      api.setBucketResearchMode(bucketId, mode).catch(() => void refresh())
    },
    // Toggle a per-item research opt-in (meaningful in 'selected' mode). Checking
    // an item auto-enqueues it server-side through the dedupe gate.
    setItemSelected(bucketId, itemId, selected) {
      if (tree == null)
        return
      const t = clone(tree)
      const a = findBucket(t, bucketId)?.albums.find(x => x.itemId === itemId)
      if (a)
        a.researchSelected = selected
      setTree(t)
      api.setItemResearchSelected(bucketId, itemId, selected).catch(() => void refresh())
    },
  }
  if (!isOwner) {
    ops.setResearchMode = undefined
    ops.setItemSelected = undefined
  }
  // Keep the reverse-DnD (PB_BOARD_DROP) listener reading the LIVE tree + ops without
  // re-subscribing every render (ops is a fresh object per render).
  opsRef.current = ops

  // Drop an album on the trash dock: optimistic splice + DELETE, then stash a
  // recoverable entry. Restore re-adds it via the normal item route.
  function trashAlbum(itemId: string, fromBucketId: string) {
    endDrag()
    if (tree == null)
      return
    const found = findAlbum(tree, itemId)
    // Defense in depth (callers already gate on albumId): the trash can only restore
    // album members via re-add, so never trash a non-album row — it would DELETE
    // server-side and then be unrecoverable on 복원.
    if (found && !found.album.albumId)
      return
    const t = clone(tree)
    const src = findBucket(t, fromBucketId)
    if (src) {
      const i = src.albums.findIndex(a => a.itemId === itemId)
      if (i >= 0)
        src.albums.splice(i, 1)
    }
    setTree(t)
    if (found)
      setTrash(prev => [{ tid: itemId, album: found.album, fromBucketId, fromName: found.bucketName }, ...prev])
    // BUG-20: a still-optimistic copy (copyAlbum's temp tile) has no server row
    // yet — DELETE-ing its temp id would be a garbage request the server can't
    // map to anything. Mark it instead; copyAlbum's own resolution handler reads
    // this set and deletes the real row once (if) it lands.
    if (itemId.startsWith('temp:')) {
      trashedTempIdsRef.current.add(itemId)
      return
    }
    api.deleteBucketItem(fromBucketId, itemId).catch(() => void refresh())
  }

  // Restore: re-add to the original bucket (or the first root if it's gone), memo and
  // flags included. A 409 means it's already back, so the entry is cleared — unless that
  // would throw away a memo the bucket's row does not have.
  function restoreTrash(tid: string) {
    const entry = trash.find(x => x.tid === tid)
    if (!entry || tree == null || restoringTrash.current.has(tid))
      return
    const target = findBucket(tree, entry.fromBucketId) ? entry.fromBucketId : tree[0]?.id
    if (!target) {
      setTrash(prev => prev.filter(x => x.tid !== tid))
      return
    }
    const restoreId = entry.album.albumId
    if (!restoreId) {
      setTrash(prev => prev.filter(x => x.tid !== tid))
      return
    }
    restoringTrash.current.add(tid)
    restoreAlbumItem(target, { ...entry.album, albumId: restoreId })
      .then(({ item, details }) => {
        if (item)
          appendAdded(target, item)
        else
          void refresh()
        if (details === 'saved')
          setTrash(prev => prev.filter(x => x.tid !== tid))
        else
          setFlash(details === 'kept' ? '이미 그 버킷에 있어요' : '메모를 되돌리지 못했어요. 다시 시도해 주세요.')
      })
      .catch(() => {
        setFlash('되돌리지 못했어요. 다시 시도해 주세요.')
        void refresh()
      })
      .finally(() => restoringTrash.current.delete(tid))
  }

  function confirmBucketDelete() {
    if (pendingBucketDelete == null || tree == null) {
      setPendingBucketDelete(null)
      return
    }
    const { id } = pendingBucketDelete
    // FEAT-playback-bucket-player Step 5 — last cosmetic stop before the optimistic
    // removal. The two entry points below already hide/refuse the action, so reaching
    // here means a state we didn't anticipate; the backend answers 409 either way, but
    // without this the row would blink out and then come back on the refresh (exactly
    // the behavior observed in prod after Step 3 shipped the server guard alone).
    const target = findBucket(tree, id)
    const blocked = target ? systemBucketInSubtree(target) : null
    if (blocked != null) {
      setPendingBucketDelete(null)
      setFlash(deleteBlockedMessage(target!, blocked))
      return
    }
    const t = clone(tree)
    removeBucketNode(t, id)
    const endMutation = bucketStore.beginStructuralMutation()
    setTree(t)
    setExpandedBucketIds((prev) => {
      if (!prev.has(id))
        return prev
      const next = new Set(prev)
      next.delete(id)
      return next
    })
    setPendingBucketDelete(null)
    finishStructuralMutation(
      endMutation,
      bucketStore.enqueueStructuralMutation(
        async ({ tree: replayTree, commitTree }) => {
          await api.deleteBucket(id)
          commitTree(projectedBucketDelete(replayTree, id))
        },
        replayTree => projectedBucketDelete(replayTree, id),
      ),
    )
  }

  // Append the row an add returned to the LATEST tree: the modal can be closed and
  // the board edited while the add is in flight. A refresh in between may already
  // have brought the row.
  function appendAdded(bucketId: string, item: BoardAlbum) {
    setTree((prev) => {
      if (prev == null)
        return prev
      const t = clone(prev)
      const dst = findBucket(t, bucketId)
      if (dst && !dst.albums.some(a => a.itemId === item.itemId))
        dst.albums.push(item)
      return t
    })
  }

  async function onAddAlbum(album: { id: string, title: string }): Promise<AddOutcome> {
    if (!addingTo)
      return { status: 'error', message: '버킷을 찾을 수 없어요' }
    try {
      const { item, conflict } = await api.addBucketItem(addingTo.id, album.id)
      if (conflict)
        return { status: 'conflict' }
      if (item)
        appendAdded(addingTo.id, item)
      return { status: 'added', alreadyReviewed: item?.alreadyReviewed ?? false }
    }
    catch {
      return { status: 'error', message: '담지 못했어요' }
    }
  }

  // FEAT-my-buckit-artist: add a single artist (from the search modal) to an Artist
  // bucket. Mirrors onAddAlbum — optimistic push of the returned member row, 409 →
  // conflict ('이미 담겨 있어요').
  async function onAddArtist(artist: { id: string, name: string }): Promise<AddOutcome> {
    if (!addingTo)
      return { status: 'error', message: '버킷을 찾을 수 없어요' }
    try {
      const { item, conflict } = await api.addBucketArtist(addingTo.id, artist.id)
      if (conflict)
        return { status: 'conflict' }
      if (item)
        appendAdded(addingTo.id, item)
      return { status: 'added', alreadyReviewed: false }
    }
    catch {
      return { status: 'error', message: '담지 못했어요' }
    }
  }

  // FEAT-my-buckit-artist Step 4: close the create menu then create a root bucket
  // of the chosen type.
  function createBucketOfType(type: 'general' | 'artist') {
    setCreateMenuOpen(false)
    ops.addBucket(null, type)
  }

  if (error && tree == null) {
    return (
      <div>
        <SectionTitle title="My Buckit" />
        <div className="panel" style={{ padding: 32, textAlign: 'center' }}>
          <span className="meta">버킷을 불러오지 못했어요</span>
        </div>
      </div>
    )
  }

  // Props shared by every inline bucket node and its content.
  const shared: SharedProps = { ops, onOpen, ratings, libState: libAlbumMap, listenedAlbumIds, markedAlbumIds, dropTarget, setDropTarget, dropReject, setDropReject, draggingId, setDraggingId, draggingBucket, setDraggingBucket, settlingBucket, settleBucketDrag, setDragKind, dragKind, bucketViews, setBucketViews, researchStatus, openAlbumSheet: setAlbumSheet, openBucketSheet: setBucketSheet, newItemIds }
  // FEAT-my-buckit-artist Step 4: the tree narrowed by the board-level type filter.
  const visibleTree = pruneByType(normalTree, boardType)

  return (
    <div>
      <SectionTitle
	kicker={tree == null ? '불러오는 중…' : `${normalTree.length}개 버킷`}
	title="My Buckit"
	right={(
          <div style={{ display: 'flex', gap: 8 }}>
            <button
	type="button"
	className="btn"
	aria-label="Pocket Buckit 열기/닫기"
	aria-expanded={pocketOpen}
	title="Pocket Buckit 열기/닫기"
	onClick={() => window.dispatchEvent(new CustomEvent(PB_TOGGLE_EVENT))}
            >
              🪣 Pocket
            </button>
            <button type="button" className="btn" onClick={() => setTrashOpen(true)}>
              🗑 휴지통
              {trash.length ? ` · ${trash.length}` : ''}
            </button>
            <div ref={createMenuRef} style={{ position: 'relative' }}>
              <button type="button" className="btn btn-solid" disabled={tree == null} aria-haspopup="menu" aria-expanded={createMenuOpen} onClick={() => setCreateMenuOpen(o => !o)}>＋ 버킷</button>
              {createMenuOpen && (
                <div role="menu" style={{ position: 'absolute', right: 0, top: 'calc(100% + 6px)', zIndex: 20, minWidth: 168, background: 'var(--color-bg)', border: '1px solid var(--color-border)', borderRadius: 8, boxShadow: '0 8px 26px rgba(26,26,26,.18)', padding: 5 }}>
                  <button type="button" role="menuitem" className="lf-menu-row" style={CREATE_MENU_ROW} onClick={() => createBucketOfType('general')}>일반 버킷</button>
                  <button type="button" role="menuitem" className="lf-menu-row" style={CREATE_MENU_ROW} onClick={() => createBucketOfType('artist')}>아티스트 버킷</button>
                </div>
              )}
            </div>
          </div>
        )}
      />
      {/* FEAT-my-buckit-artist Step 4: board-level type filter. Narrows the tree to
          buckets of the chosen type (ancestors preserved); 전체 shows everything,
          incl. system buckets. */}
      {tree != null && normalTree.length > 0 && (
        <div role="group" aria-label="버킷 종류 필터" style={{ display: 'flex', alignItems: 'center', gap: 6, margin: '0 0 16px' }}>
          {([['all', '전체'], ['general', '일반'], ['artist', '아티스트']] as const).map(([v, l]) => (
            <button
	key={v}
	type="button"
	className="chip"
	aria-pressed={boardType === v}
	onClick={() => setBoardType(v)}
	style={boardType === v ? { background: 'var(--color-text)', color: 'var(--color-bg)', borderColor: 'var(--color-text)' } : undefined}
            >
              {l}
            </button>
          ))}
        </div>
      )}
      {recent != null && recent.length > 0 && (
        <div
	className="panel crate-spotify"
	style={{ padding: 0, marginBottom: 22 }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 9, padding: '12px 14px', borderBottom: '1px solid var(--color-border-soft)' }}>
            <span className="serif" style={{ fontSize: 16, fontWeight: 500, whiteSpace: 'nowrap' }}>최근 들은 앨범</span>
          </div>
          <div style={{ display: 'flex', gap: 14, padding: 14, overflowX: 'auto', alignItems: 'flex-start' }}>
            {recent.map(a => (
              <div key={a.itemId} style={{ flex: '0 0 116px', width: 116 }}>
                <AlbumChip album={a} bucketId={RECENT_ID} rated={false} score={null} onOpen={onOpen} copySource draggingId={draggingId} setDraggingId={setDraggingId} setDragKind={setDragKind} onTouchActions={() => setAlbumSheet({ album: a, bucketId: RECENT_ID, copySource: true, fromLib: false })} />
              </div>
            ))}
          </div>
        </div>
      )}
      <RatingSmartTile
	id={RATING_DONE_ID}
	title="평가한 앨범"
	hint="앨범을 끌어 놓으면 평가해요"
	albums={ratedTileAlbums}
	ratings={ratings}
	onOpen={onOpen}
	onDropAlbum={openRatedDrop}
	draggingId={draggingId}
	setDraggingId={setDraggingId}
	setDragKind={setDragKind}
      />
      <RatingSmartTile
	id={RATING_PLANNED_ID}
	title="평가할 앨범"
	hint="앨범을 끌어 놓으세요"
	albums={plannedTileAlbums}
	ratings={null}
	onOpen={onOpen}
	onDropAlbum={markRatedPlanned}
	onRemove={unmarkRatedPlanned}
	draggingId={draggingId}
	setDraggingId={setDraggingId}
	setDragKind={setDragKind}
      />
      <RatingSmartTile
	id={RATING_RERATE_ID}
	title="다시 들어볼 앨범"
	hint="앨범을 끌어 놓으면 별점이 지워져요"
	albums={rerateTileAlbums}
	// No score badge by definition — the star was withdrawn; that IS the state.
	ratings={null}
	onOpen={onOpen}
	onDropAlbum={startRerateDrop}
	draggingId={draggingId}
	setDraggingId={setDraggingId}
	setDragKind={setDragKind}
      />

      {tree == null && (
        <div className="lf-skel-stack" aria-busy="true" aria-label="불러오는 중" style={{ gap: 18 }}>
          {[0, 1].map(s => (
            <div key={s} className="panel" style={{ padding: 16 }}>
              <div className="lf-skeleton" style={{ height: 18, width: 160, marginBottom: 14 }} />
              <div style={{ display: 'flex', gap: 12 }}>
                {Array.from({ length: 5 }, (_, i) => (
                  <div key={i} className="lf-skeleton" style={{ width: 96, height: 96, flex: '0 0 96px' }} />
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {tree != null && (
        <main className="bb-inline-board" aria-label="버킷">
          {/* Owner-only, like every read and sync behind it (useSpotifyLibrary,
              `provisioned_owner_id` on both routes): a member never gets a library
              bucket, so the section would only show a failure line and a dead
              다시 동기화 — whether or not they connected Spotify (audit #14). */}
          {isOwner && (
          <section className="bb-spotify-library-section" aria-label="Spotify 라이브러리">
            <div className="bb-inline-section-head">
              <span className="meta" style={{ color: 'color-mix(in srgb, var(--color-spotify) 45%, var(--color-text))' }}>Spotify 라이브러리</span>
              {/* Syncs by itself on every entry (FEAT-spotify-library-autosync); the
                  button stays as a manual retry and shows the in-flight state. */}
              <button type="button" className="chip" disabled={syncing} onClick={() => void runLibrarySync()}>
                {syncing ? '새로고침 중…' : '새로고침'}
              </button>
            </div>
            {libState?.needs_reauth && (
              <div className="mono" style={{ marginBottom: 9, padding: '6px 8px', borderRadius: 4, fontSize: 'var(--text-xs)', color: '#fff', background: 'var(--color-accent)' }}>Spotify를 다시 연결해 주세요</div>
            )}
            {libState != null && libState.writes_enabled === false && (
              <div className="mono" style={{ marginBottom: 9, padding: '6px 8px', borderRadius: 4, fontSize: 'var(--text-xs)', color: 'oklch(0.42 0.10 70)', background: 'oklch(0.95 0.04 80)' }}>Spotify에는 반영되지 않아요</div>
            )}
            {libBucket ?
              <BucketInlineList items={[libBucket]} parentId={null} depth={0} expandedIds={expandedBucketIds} toggleExpanded={toggleExpanded} shared={shared} /> :
              <div className="mono" style={{ padding: '10px 8px 4px', fontSize: 'var(--text-xs)', lineHeight: 1.5, color: 'var(--color-faded)' }}>{syncing ? '불러오는 중…' : '아직 불러오지 못했어요'}</div>}
          </section>
          )}

          <section aria-label="내 버킷">
            <div className="meta bb-inline-section-label">버킷</div>
            {visibleTree.length > 0 && (
              <BucketInlineList items={visibleTree} parentId={null} depth={0} expandedIds={expandedBucketIds} toggleExpanded={toggleExpanded} shared={shared} />
            )}
            {normalTree.length === 0 && (
              <div className="mono bb-inline-empty">버킷이 없어요</div>
            )}
            {normalTree.length > 0 && visibleTree.length === 0 && (
              <div className="mono bb-inline-empty">{boardType === 'artist' ? '버킷이 없어요' : '버킷이 없어요'}</div>
            )}
          </section>
        </main>
      )}

      {/* trash dock — a single center-bottom card, mounted only while dragging an
          album or bucket. PORTALED to <body>: .lf-rise (the tab-content wrapper)
          keeps a filled identity transform after its entrance animation
          (matrix(1,0,0,1,0,0) ≠ none), which makes it the containing block for
          position:fixed — so rendering in-tree pinned the dock to lf-rise's box
          instead of the viewport. Portaling escapes that. No backdrop/blur: the
          buckets behind stay crisp so you can keep dropping onto them. */}
      {(dragKind === 'member' || dragKind === 'bucket') && typeof document !== 'undefined' && createPortal(
        <TrashDock
	trashCount={trash.length}
	onTrashAlbum={trashAlbum}
	onTrashBucket={(id) => {
            const b = tree ? findBucket(tree, id) : null
            // A system bucket dragged to the trash is refused with a reason rather
            // than opening a confirm dialog whose only possible outcome is a 409.
            const blocked = b ? systemBucketInSubtree(b) : null
            if (b && blocked != null) {
              setFlash(deleteBlockedMessage(b, blocked))
              return
            }
            setPendingBucketDelete({ id, name: b?.name ?? '' })
          }}
        />,
        document.body,
      )}

      {addingTo && addingTo.type === 'artist' && (
        <AddArtistModal
	bucketName={addingTo.name}
	existingArtistIds={new Set((tree && findBucket(tree, addingTo.id)?.albums.map(a => a.artistId).filter((id): id is string => id != null)) ?? [])}
	onAdd={onAddArtist}
	onClose={() => setAddingTo(null)}
        />
      )}
      {addingTo && addingTo.type !== 'artist' && (
        <AddAlbumModal
	bucketName={addingTo.name}
	existingAlbumIds={new Set((tree && findBucket(tree, addingTo.id)?.albums.map(a => a.albumId).filter((id): id is string => id != null)) ?? [])}
	onAdd={onAddAlbum}
	onClose={() => setAddingTo(null)}
        />
      )}

      {trashOpen && (
        <TrashDrawer
	trash={trash}
	onRestore={restoreTrash}
	onPurge={tid => setTrash(prev => prev.filter(x => x.tid !== tid))}
	onEmpty={() => setTrash(() => [])}
	onClose={() => setTrashOpen(false)}
        />
      )}

      {pendingBucketDelete && (
        <div className="qb-modal-scrim" onClick={() => setPendingBucketDelete(null)} role="presentation">
          <div ref={confirmModalRef} className="qb-modal" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="버킷 삭제 확인" style={{ maxWidth: 400 }}>
            <header className="qb-modal-head">
              <h3 className="qb-modal-title">이 버킷을 삭제할까요?</h3>
              <button type="button" className="qb-modal-close" onClick={() => setPendingBucketDelete(null)} aria-label="닫기">✕</button>
            </header>
            <div style={{ padding: 'var(--space-4) var(--space-5) var(--space-5)' }}>
              <p className="sans" style={{ fontSize: 13.5, color: 'var(--color-subtle)', lineHeight: 1.65, margin: 0 }}>
                {pendingBucketDelete.name ?
                  (
                    <>
                      ‘
                      <span className="serif italic" style={{ color: 'var(--color-text)' }}>{pendingBucketDelete.name}</span>
                      ’
                    </>
                  ) :
                  '이 버킷'}
                {' 안의 하위 버킷과 앨범도 함께 삭제돼요. 되돌릴 수 없어요. 평론은 그대로 남아요.'}
              </p>
              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 20 }}>
                <button type="button" className="btn" onClick={() => setPendingBucketDelete(null)}>취소</button>
                <button type="button" className="btn btn-solid" onClick={confirmBucketDelete}>삭제</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── touch fallback (coarse pointers) — album / bucket action sheets +
          the shared bucket picker. These mirror the drag paths: every action
          runs the SAME ops a drop would. Reorder-before-a-specific-cover is
          dropped on touch (append is fine). Desktop never opens these (the
          ⋯ triggers are coarse-pointer-only). */}
      {albumSheet && (
        <ActionSheet
	title={albumSheet.album.title}
	subtitle={albumSheet.album.artist}
	onClose={() => setAlbumSheet(null)}
	actions={(() => {
            const s = albumSheet
            const list: SheetAction[] = []
            // FEAT-member-player 6b — the bucket-row "이 앨범 재생" entry (deferred
            // here from front #302 by the file-ownership split). Connect
            // active-device play with the member token; the play click is the only
            // trigger (rule #9 — the sole server hit is the async token mint), and
            // outcomes land in the board's transient toast.
            // FEAT-album-review-authoring Step 1 — the mark, spelled out. The
            // cover pill is a 26px glyph; on touch the sheet is where an action
            // gets a name, and this one needs its privacy said out loud.
            // Owner-only (Step 4), same rule as the cover pill. Touch is the other
            // way into this action and would otherwise keep it reachable.
            if (isOwner && s.album.albumId && s.album.itemType === 'album' && !s.fromLib) {
              const markId = s.album.albumId
              const isMarked = markedAlbumIds.has(markId)
              list.push({
                label: isMarked ? '평론 쓸 앨범 표시 해제' : '평론 쓸 앨범으로 표시 (나만 보여요)',
                onClick: () => {
                  setAlbumSheet(null)
                  toggleMark(markId)
                },
              })
            }
            if (s.album.albumId && s.album.itemType === 'album') {
              const albumId = s.album.albumId
              list.push({
                label: '재생 ▶',
                onClick: () => {
                  setAlbumSheet(null)
                  // Step 6b: ▶ replaces the playback queue with this album and plays
                  // it, through the session — the ladder underneath is unchanged.
                  void playbackSession.replaceQueueAndPlay({ kind: 'album', albumId, title: s.album.title }).then((r) => {
                    const undo = r.undo
                    const runUndo = undo ? () => void undo().then(u => setFlash(u.message)) : null
                    if (!r.ok && r.play?.ok === false && r.play.reason === 'token' && r.play.status === 'disconnected') {
                      setFlash('설정에서 Spotify를 연결하면 재생할 수 있어요.', runUndo)
                      return
                    }
                    setFlash(r.message, runUndo)
                  })
                },
              })
            }
            if (s.copySource || s.fromLib) {
              list.push({
                label: '버킷에 담기',
                onClick: () => {
                  setAlbumSheet(null)
                  setPicker({
                    title: '버킷에 담기',
                    onPick: (to) => {
                      if (to && s.album.albumId)
                        ops.copyAlbum(s.album.albumId, to)
                      setPicker(null)
                    },
                  })
                },
              })
            }
            else {
              list.push({
                label: '다른 버킷으로 옮기기',
                onClick: () => {
                  setAlbumSheet(null)
                  setPicker({
                    title: '다른 버킷으로 옮기기',
                    skip: b => b.id === s.bucketId,
                    onPick: (to) => {
                      if (to && to !== s.bucketId)
                        ops.insertAlbum(s.album.itemId, s.bucketId, to, null)
                      setPicker(null)
                    },
                  })
                },
              })
            }
            // 휴지통: normal items, and myblog_added library items (a 기존/preexisting
            // library album can't be trashed — mirrors TrashDock.accepts()). `s.album.albumId`
            // gates out non-album members that the trash can't restore (would vanish on 복원).
            if (!s.copySource && !(s.fromLib && s.source === 'preexisting') && !!s.album.albumId) {
              list.push({
                label: '휴지통으로',
                danger: true,
                onClick: () => {
                  trashAlbum(s.album.itemId, s.bucketId)
                  setAlbumSheet(null)
                },
              })
            }
            return list
          })()}
        />
      )}

      {bucketSheet && (
        <ActionSheet
	title={bucketSheet.name}
	onClose={() => setBucketSheet(null)}
	actions={[
            {
              label: '옮기기',
              onClick: () => {
                const b = bucketSheet
                setBucketSheet(null)
                setPicker({
                  title: '옮길 위치',
                  allowRoot: true,
                  // Can't nest a bucket into itself or its own subtree.
                  skip: t => subtreeHas(b, t.id),
                  onPick: (to) => {
                    if (to == null)
                      ops.moveBucketTo(b.id, null, null)
                    else
                      ops.moveBucketInto(b.id, to)
                    setPicker(null)
                  },
                })
              },
            },
            // 삭제 is omitted for a system bucket (Playback / Spotify 라이브러리 /
            // 청취 예정) — the server refuses it with 409, so offering it would only
            // ever produce a failure. 옮기기 above deliberately STAYS: the
            // Playback Bucket is non-deletable but fully position-movable (T1), so
            // hiding the whole menu would take away something the owner still has.
            ...(systemBucketInSubtree(bucketSheet) != null ?
              [] :
              [{
                label: '삭제',
                danger: true,
                onClick: () => {
                  setPendingBucketDelete({ id: bucketSheet.id, name: bucketSheet.name })
                  setBucketSheet(null)
                },
              }]),
          ]}
        />
      )}

      {picker && tree && (
        <BucketPickerSheet
	title={picker.title}
	tree={normalTree}
	skip={picker.skip}
	allowRoot={picker.allowRoot}
	onPick={picker.onPick}
	onClose={() => setPicker(null)}
        />
      )}

      {/* FEAT-my-buckit-artist: source-expansion feedback toast (참여 아티스트 N명…). */}
      {flash && typeof document !== 'undefined' && createPortal(
        <div role="status" style={{ position: 'fixed', left: '50%', bottom: 28, transform: 'translateX(-50%)', zIndex: 101, background: 'var(--color-text)', color: 'var(--color-bg)', borderRadius: 6, padding: '10px 16px', fontSize: 13, boxShadow: '0 6px 22px rgba(26,26,26,.28)' }}>
          {flash.label}
          {flash.undo && (
            <button
	type="button"
	onClick={() => {
                flash.undo?.()
                setFlash(null)
              }}
	style={{ marginLeft: 12, background: 'none', border: 'none', padding: 0, color: 'inherit', font: 'inherit', fontSize: 13, textDecoration: 'underline', cursor: 'pointer' }}
            >
              되돌리기
            </button>
          )}
        </div>,
        document.body,
      )}
    </div>
  )
}
