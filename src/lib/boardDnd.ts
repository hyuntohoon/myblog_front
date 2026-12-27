// Bucket-board drag-and-drop decision logic — the pure routing + acceptance rules
// shared by the board cards, the trash dock, and the reverse-DnD Pocket bridge.
// Extracted from BucketBoard.tsx by REFACTOR-frontend-member-surface Step 4a: the
// native-DnD gesture wiring (event handlers, the module-level payload, dragKind
// state, the window-event bridge) stays in the component, but the DECISIONS —
// which drop is accepted and which `ops` call a drop maps to — live here as pure
// functions so they are unit-testable in jsdom (the drop routing is
// headless-reproducible; only the gesture/overlay needs a real browser).
import type { BoardBucket } from './buckets'
import { findBucket, PLAYBACK_TYPE, SLIB_KIND, subtreeHas } from './buckets'

// The live drag payload (native DnD can't carry object refs reliably, so
// BucketBoard keeps one module-level payload of this shape).
//
// ARCH-entity-interaction-v2 Step 3: surfaces now build the typed `DragPayload`
// (@lib/entityDrag) and adapt to this shape at the rule boundary — the rules below are
// a verified asset and were not rewritten. `kind: 'member'` is the E2 rename: it was
// spelled 'album' but has always meant "a member of any type" (album / track / artist /
// review / playback / snapshot rows all drag as it), which is exactly the confusion the
// entity contract exists to end. Nothing about the value's meaning changed.
//
// `copy` (with `albumId`) marks a drag originating from the pinned 최근 들은 앨범
// strip: dropping it copies the album in (addBucketItem) instead of moving a
// bucket item. Synthetic id; not a real review_bucket_items row.
// `copy` (recent strip) and `fromLib` (the spotify_library bucket) both drop as a
// COPY into a target bucket; `fromLib` additionally keeps `itemId`/`source` so it can
// still be moved to the trash (only when source==='myblog_added' — a 기존/preexisting
// album is never deletable). `albumId` is carried on every album drag so a drop INTO
// the library bucket can copy by album id without a tree lookup.
export interface DndItem { kind: 'member' | 'bucket', itemId?: string, fromBucketId?: string, bucketId?: string, copy?: boolean, albumId?: string | null, fromLib?: boolean, source?: string, trackId?: string | null, artistId?: string | null, srcItemType?: string }

// The subset of BucketBoard's `Ops` that a drop dispatches to. Declared here (not
// imported from the component) so this module has no dependency on BucketBoard;
// the component's full `Ops` structurally satisfies it.
export interface DropOps {
  tree: BoardBucket[]
  copyAlbum: (albumId: string, toBucketId: string) => void
  insertAlbum: (itemId: string, fromBucketId: string, toBucketId: string, beforeItemId: string | null, bakeOrder?: string[]) => void
  moveBucketInto: (bucketId: string, targetId: string | null) => void
  expandSource: (bucketId: string, source: { albumId: string } | { trackId: string }) => void
  /** FEAT-playback-bucket-player: append ONE track to the Playback Bucket (a copy). */
  queueTrack: (bucketId: string, trackId: string) => void
  addTrack: (bucketId: string, trackId: string) => void
  /** FEAT-playback-bucket-player: append an album's tracks, in album order. */
  expandAlbumTracks: (bucketId: string, albumId: string) => void
}

// FEAT-my-buckit-artist: an Artist bucket accepts only an artist member (move) or
// an album/track SOURCE that expands into its credited artists. A source bearing
// no artist (review/playback/snapshot tile) is rejected at drag-over — no glow, no
// optimistic insert. General buckets accept all (today's behavior).
//
// FEAT-playback-bucket-player adds the third branch: the Playback Bucket holds
// TRACKS, so it takes a track source (one queued row) or an album source (expanded
// into its tracks) and rejects an ARTIST source — the Artist-bucket rule inverted.
// Rejection is drag-over styling only (the target stays in place and mutes; the
// tray never reflows mid-drag, the D-series invariant); the server re-checks and
// 400s, so this can only ever be a preview of the real gate, never the gate itself.
// ARCH-entity-interaction-v2 E3 adds the fourth branch, and it is a FIX, not a new rule:
// the sync-owned spotify_library bucket takes albums only, and `routeAlbumDrop` below has
// always refused everything else — but this gate keyed on `type` while the library is
// identified by `kind`, so a track / artist row dragged onto it highlighted as ACCEPTED
// and then did nothing on drop. The outcome was already right; the drag-over preview lied
// about it. Gating on `kind` makes the two agree. No `ops` call changes: the rows this now
// refuses are exactly the rows `routeAlbumDrop` was already dropping on the floor.
//
// `!it.trackId` is belt-and-braces in the same spirit as the playback branch below: today
// a track row carries a null `albumId`, so `!!it.albumId` alone would already refuse it,
// but E1 defines a track ref as carrying its PARENT album — the moment a source fills that
// in, `albumId` alone would start copying the parent album into the library.
export function canAcceptAlbumDrag(bucket: BoardBucket, it: DndItem): boolean {
  if (bucket.kind === SLIB_KIND)
    return !!it.albumId && !it.trackId && it.srcItemType !== 'artist'
  if (bucket.type === PLAYBACK_TYPE)
    return it.srcItemType !== 'artist' && (!!it.albumId || !!it.trackId)
  if (bucket.type !== 'artist')
    return true
  return it.srcItemType === 'artist' || !!it.albumId || !!it.trackId
}

// ARCH-entity-interaction-v2 E3 — the reject-cell reason label. NOT a gate: this reads
// the same three branches `canAcceptAlbumDrag` already answers and names what the
// target DOES accept, for the "muted + concise reason" reject visual the matrix
// requires (§E3 state table). General is omitted on purpose — it accepts every member,
// so it never has a reject cell to explain. Mirrors the tray's `${leaf.accepts}만
// 받아요` line (`PocketTray.tsx`) so the board's reject wording matches the precedent
// that already ships this contract.
export function memberAcceptsLabel(bucket: BoardBucket): string | null {
  if (bucket.kind === SLIB_KIND)
    return '앨범'
  if (bucket.type === PLAYBACK_TYPE)
    return '곡, 앨범'
  if (bucket.type === 'artist')
    return '아티스트, 앨범, 곡'
  return null
}

// A bucket drag is accepted onto `bucket` when it is a different bucket and `bucket`
// is not inside the dragged bucket's own subtree (cycle guard).
export function canAcceptBucketDrag(tree: BoardBucket[], bucket: BoardBucket, it: DndItem): boolean {
  if (it.kind !== 'bucket')
    return false
  if (it.bucketId === bucket.id)
    return false
  const src = it.bucketId ? findBucket(tree, it.bucketId) : null
  return !(src && subtreeHas(src, bucket.id))
}

// FEAT-pocket-buckit-viewers Track A — route a member/bucket drop onto a target
// bucket using the board's ops. The SINGLE source of drop semantics: the BucketCard
// onDrop AND the reverse-DnD PB_BOARD_DROP listener both call it, so a board member
// dropped on a Pocket target (tray chip / open drawer) behaves IDENTICALLY to
// dropping it on the board card — General add/move, Artist source-expansion
// (album/track → credited artists), the Spotify-library copy/guard, and
// bucket-into-bucket — all reused verbatim, no fork.
export function routeAlbumDrop(target: BoardBucket, it: DndItem, ops: DropOps): boolean {
  const isLib = target.kind === SLIB_KIND
  // The sync-owned library bucket holds only albums — a track/null-album row has nothing
  // to reconcile against Spotify, so reject it.
  if (isLib && it.kind === 'member' && !it.albumId)
    return false
  // FEAT-playback-bucket-player: the Playback Bucket takes tracks. A track/playback
  // member queues as ONE appended row — a COPY, not a move: the source row stays in
  // the collection it came from, because queueing a track is not removing it. An
  // album SOURCE expands into its tracks (album order, N rows); the album row itself
  // is never stored. Duplicates are deliberate (D8) — re-queueing a track you already
  // queued appends another entry rather than 409ing.
  //
  // The same-bucket guard mirrors the other two branches, and here it is what keeps
  // the duplicate rule from swallowing a reorder: dragging a queue row onto its own
  // bucket is a reposition (the cover insert-before path handles it), never a request
  // for a second copy of itself.
  if (target.type === PLAYBACK_TYPE && it.kind === 'member') {
    if (it.fromBucketId === target.id)
      return false
    if (it.trackId) {
      ops.queueTrack(target.id, it.trackId)
      return true
    }
    if (it.albumId) {
      ops.expandAlbumTracks(target.id, it.albumId)
      return true
    }
    return false
  }
  // Artist bucket: an artist member moves/adds in; an album/track SOURCE expands into its
  // credited artists (the source row itself is never stored). A non-artist-bearing source
  // no-ops (it is rejected at drag-over upstream, so it never reaches here in practice).
  if (target.type === 'artist' && it.kind === 'member') {
    if (it.srcItemType === 'artist') {
      if (!it.itemId || !it.fromBucketId || it.fromBucketId === target.id)
        return false
      ops.insertAlbum(it.itemId, it.fromBucketId, target.id, null)
      return true
    }
    else if (it.albumId) {
      ops.expandSource(target.id, { albumId: it.albumId })
      return true
    }
    else if (it.trackId) {
      ops.expandSource(target.id, { trackId: it.trackId })
      return true
    }
    return false
  }
  // COPY when dropping into the library bucket, or the source is a copy/library item;
  // otherwise a normal move/add. Bucket-into-bucket guarded against self / cycle.
  const copyIn = isLib || it.copy || it.fromLib
  // A song carries its parent album's id; it is still the song that was dropped.
  if (it.kind === 'member' && copyIn && it.trackId && !isLib) {
    ops.addTrack(target.id, it.trackId)
    return true
  }
  else if (it.kind === 'member' && copyIn && it.albumId) {
    ops.copyAlbum(it.albumId, target.id)
    return true
  }
  else if (it.kind === 'member' && it.itemId && it.fromBucketId && it.fromBucketId !== target.id) {
    // Same-bucket guard (mirrors the artist branch): dropping a member on its own
    // bucket would otherwise persist a spurious reorder (PUT /api/buckets/reorder).
    ops.insertAlbum(it.itemId, it.fromBucketId, target.id, null)
    return true
  }
  else if (it.kind === 'bucket' && it.bucketId && it.bucketId !== target.id) {
    const src = findBucket(ops.tree, it.bucketId)
    if (!(src && subtreeHas(src, target.id))) {
      ops.moveBucketInto(it.bucketId, target.id)
      return true
    }
  }
  return false
}
