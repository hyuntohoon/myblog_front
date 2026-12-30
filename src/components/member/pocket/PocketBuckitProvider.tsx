// FEAT-pocket-buckit Step 1 — the Pocket context: the persisted user-selectable
// design + the live bucket leaves + runtime tray state.
// Single instance, mounted once site-wide by PocketBuckit (the island).
//
// FEAT-pocket-buckit-workspace Step A — the single quick-inspect drawer became a
// MULTI-drawer workspace: several bucket mini-drawers open at once, each movable /
// focusable / closable independently, brought-to-front on re-click, never duplicated.
// A separate `editMode` (NOT derived from any drawer being open) gates removal +
// reorder. State kept deliberately separate (request §9): tray leaves, the open-drawer
// set, per-bucket persisted positions, the focus z-order, and edit mode are distinct.
import type { Dispatch, ReactNode, SetStateAction } from 'react'
import type { BoardBucket } from '@lib/buckets'
import type { PocketBuckitDesign } from '@lib/pocketBuckit/design'
import type { PocketLeaf } from '@lib/pocketBuckit/leaf'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { isLoggedIn } from '@lib/auth'
import { getAuthIdentity, subscribeAuthIdentity } from '@lib/authIdentity'
import { addBucketItem, addBucketPlayback, addBucketTrack, deleteBucket as apiDeleteBucket, deleteBucketItem, expandAlbumTracks, expandSourceArtists, findBucket, isManualAddTarget, moveBucket, PLAYBACK_TYPE } from '@lib/buckets'
import { playbackSession } from '@lib/playback/session'
import { bucketStore, useBucketStore } from '@lib/pocketBuckit/bucketStore'
import { POCKET_DESIGN } from '@lib/pocketBuckit/design'
import { completeExternalAlbumDrop, completeExternalTrackDrop } from '@lib/pocketBuckit/externalAlbumDrop'
import { restoreAlbumItem } from '@lib/pocketBuckit/itemDetails'
import { bucketsToLeaves } from '@lib/pocketBuckit/leaf'

// Stable empty tree so a null cache doesn't churn the leaves/flatBuckets memos.
const EMPTY_BUCKETS: BoardBucket[] = []

interface UndoState {
  label: string
  // Absent when the removal is not reversible (a non-album member has no album
  // re-add path) — the toast then shows no 되돌리기 button instead of a dead one.
  run?: () => Promise<void>
}

export interface DrawerPos { x: number, y: number }

/**
 * One open mini-drawer. `z` is the focus order (higher = on top); the position
 *  is NOT stored here — it lives in the persisted per-bucket map so a reopen
 *  restores it. The drawer component owns the live drag position locally.
 */
export interface OpenDrawer { bucketId: string, z: number }

interface PocketContextValue {
  design: PocketBuckitDesign
  leaves: PocketLeaf[]
  loading: boolean
  error: string | null
  refresh: () => void
  open: boolean
  // The raw useState dispatcher — accepts a boolean OR a functional updater
  // (v => !v) so cross-island toggles flip without a stale read.
  setOpen: Dispatch<SetStateAction<boolean>>
  // ── multi-drawer workspace ──────────────────────────────────────────────────
  /** The buckets whose mini-drawers are currently open (with their focus z-order). */
  openDrawers: OpenDrawer[]
  /**
   * Open the bucket's drawer, or — if already open — bring it to the front + focus it
   *  (never a duplicate drawer).
   */
  openDrawer: (bucketId: string) => void
  /** Bring an already-open drawer to the front (focus). */
  focusDrawer: (bucketId: string) => void
  /** Close a single drawer; the others stay open + put. */
  closeDrawer: (bucketId: string) => void
  /** Close every open drawer (used when the tray collapses). */
  closeAllDrawers: () => void
  /** Persist a drawer's viewport-clamped position (per bucket) after a drag/place. */
  moveDrawer: (bucketId: string, pos: DrawerPos) => void
  /** The persisted position for a bucket's drawer, or null (→ cascade default). */
  drawerPosFor: (bucketId: string) => DrawerPos | null
  /** True when the bucket has an open drawer (drives the tray chip's active ring). */
  isDrawerOpen: (bucketId: string) => boolean
  // ── edit / arrange mode (independent of drawer-open) ────────────────────────
  /** When true the tray reveals removal (× / item −) + enables drag-reorder. */
  editMode: boolean
  setEditMode: (b: boolean) => void
  // ── data ────────────────────────────────────────────────────────────────────
  bucketById: (id: string) => BoardBucket | undefined
  /**
   * Complete an external, copy-style album drop without relying on the member
   * dashboard's BucketBoard island. Home only mounts Pocket, so handing the
   * drop back to BucketBoard would make a highlighted target silently no-op.
   */
  dropExternalAlbum: (bucketId: string, albumId: string, title: string) => Promise<void>
  /** The same for a song dragged from a tracklist. */
  dropExternalTrack: (bucketId: string, track: { trackId: string, albumId: string | null, title: string }) => Promise<void>
  removeItem: (bucketId: string, itemId: string, albumId: string | null, title: string) => Promise<void>
  /**
   * Reorder a TOP-LEVEL bucket in the tray, persisted via PUT /api/buckets/{id}/move
   * (the bucket `position` column — the existing, real source of truth). Optimistic
   * local reorder, then the server's authoritative tree; reverts on failure. Nested
   * (non-root) chips are a no-op (they keep their position; no accidental reparent).
   */
  reorderBucket: (draggedId: string, targetId: string, place: 'before' | 'after') => Promise<void>
  /**
   * Delete a bucket (cascades to descendants + items). Optimistic prune; reverts on
   *  failure. Edit-mode only, behind an inline 2-tap confirm (no server undo).
   */
  deleteBucket: (bucketId: string) => Promise<void>
  undo: UndoState | null
  runUndo: () => void
}

// Per-bucket drawer positions: { [bucketId]: {x,y} }. Replaces the single-drawer
// `pb:drawer` key — now several drawers each remember where they were left.
//
// FIX-auth-identity-lifecycle Step 1 (RFC open question 1, resolved account-private):
// the map is keyed BY ACCOUNT, because its keys are bucket ids and its values are the
// shape of a private tree — how many buckets someone keeps open, and where. A shared
// `pb:drawers` handed the next account on the same device a readable list of the
// previous one's bucket ids. The unscoped key is migrated on first read and removed.
const DRAWERS_KEY_PREFIX = 'pb:drawers:'
const LEGACY_DRAWERS_KEY = 'pb:drawers'

function drawersKey(identity: string): string {
  return DRAWERS_KEY_PREFIX + identity
}

/** Drop every other account's persisted drawer positions from this device. */
function pruneOtherDrawerScopes(identity: string): void {
  if (typeof window === 'undefined')
    return
  try {
    const keep = drawersKey(identity)
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i)
      if (k && k.startsWith(DRAWERS_KEY_PREFIX) && k !== keep)
        localStorage.removeItem(k)
    }
  }
  catch { /* storage disabled */ }
}

function parseDrawerMap(raw: string | null): Record<string, DrawerPos> {
  if (!raw)
    return {}
  try {
    const v = JSON.parse(raw) as Record<string, Partial<DrawerPos>>
    const out: Record<string, DrawerPos> = {}
    for (const [id, p] of Object.entries(v ?? {})) {
      if (p && typeof p.x === 'number' && typeof p.y === 'number' && Number.isFinite(p.x) && Number.isFinite(p.y))
        out[id] = { x: p.x, y: p.y }
    }
    return out
  }
  catch { /* corrupt → empty */ }
  return {}
}

function readDrawerMap(identity: string): Record<string, DrawerPos> {
  if (typeof window === 'undefined')
    return {}
  try {
    const scoped = localStorage.getItem(drawersKey(identity))
    if (scoped !== null) {
      pruneOtherDrawerScopes(identity)
      return parseDrawerMap(scoped)
    }
    // One-time migration off the pre-Step-1 shared key. It is adopted by whoever is
    // signed in on this device first and then deleted, so it cannot leak twice.
    const legacy = localStorage.getItem(LEGACY_DRAWERS_KEY)
    if (legacy !== null) {
      localStorage.setItem(drawersKey(identity), legacy)
      localStorage.removeItem(LEGACY_DRAWERS_KEY)
      pruneOtherDrawerScopes(identity)
      return parseDrawerMap(legacy)
    }
    pruneOtherDrawerScopes(identity)
  }
  catch { /* storage disabled → in-memory only */ }
  return {}
}

// Remove a bucket (and its subtree) from the tree at any depth — optimistic delete.
function pruneBucket(tree: BoardBucket[], id: string): BoardBucket[] {
  return tree
    .filter(b => b.id !== id)
    .map(b => (b.children.length ? { ...b, children: pruneBucket(b.children, id) } : b))
}

function reorderedRoots(tree: BoardBucket[], draggedId: string, targetId: string, place: 'before' | 'after'): { tree: BoardBucket[], fromIndex: number, toIndex: number } | null {
  if (draggedId === targetId)
    return null
  const fromIndex = tree.findIndex(bucket => bucket.id === draggedId)
  if (fromIndex < 0 || tree.findIndex(bucket => bucket.id === targetId) < 0)
    return null
  const next = [...tree]
  const [moved] = next.splice(fromIndex, 1)
  let insertAt = next.findIndex(bucket => bucket.id === targetId)
  if (place === 'after')
    insertAt += 1
  next.splice(insertAt, 0, moved)
  return { tree: next, fromIndex, toIndex: next.findIndex(bucket => bucket.id === draggedId) }
}

const PocketContext = createContext<PocketContextValue | null>(null)

/** Access the Pocket context. Throws when used outside the provider. */
export function usePocket(): PocketContextValue {
  const ctx = useContext(PocketContext)
  if (!ctx)
    throw new Error('usePocket must be used within <PocketBuckitProvider>')
  return ctx
}

export function PocketBuckitProvider({ children }: { children: ReactNode }) {
  const design = POCKET_DESIGN
  // The bucket tree is no longer local state — it lives in the shared, user-scoped,
  // sessionStorage-backed bucketStore so the tray, member board, and library share one
  // source and a same-tab navigation reuses the cache instead of refetching.
  const store = useBucketStore()
  const buckets = store.tree ?? EMPTY_BUCKETS
  const loading = store.loading
  const error = store.error
  const [open, setOpen] = useState(false)
  const [openDrawers, setOpenDrawers] = useState<OpenDrawer[]>([])
  const [editMode, setEditMode] = useState(false)
  const [drawerMap, setDrawerMap] = useState<Record<string, DrawerPos>>({})
  const drawerMapRef = useRef<Record<string, DrawerPos>>({})
  drawerMapRef.current = drawerMap // fresh read inside openDrawer without a stale closure
  const topZ = useRef(0)
  const [undo, setUndo] = useState<UndoState | null>(null)
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // hydrate the drawer positions on mount (SSR renders the
  // default; client swaps). Each drawer position is re-clamped to the live viewport
  // when its drawer opens (so a stale off-screen coord is corrected).
  useEffect(() => {
    setDrawerMap(readDrawerMap(getAuthIdentity()))
  }, [])

  // FIX-auth-identity-lifecycle Step 1 — the account boundary for private Pocket UI.
  //
  // The provider is layout-mounted and `transition:persist`ed, so it is exactly the
  // thing that does NOT get torn down when the account changes in another tab. Its
  // runtime state is all account-private: which drawers are open names the user's
  // bucket ids, the undo toast holds a re-add closure that would run against the new
  // account's tree, and edit mode is a destructive affordance nobody asked for.
  // Everything here is closed rather than migrated — the tree behind it belongs to
  // someone else now, so there is nothing to carry over.
  //
  // `bucketStore` handles its own rescoping (it has a separate subscription); this
  // effect owns only the UI the provider itself holds.
  useEffect(() => subscribeAuthIdentity((identity) => {
    setOpenDrawers([])
    setEditMode(false)
    setOpen(false)
    if (undoTimer.current) {
      clearTimeout(undoTimer.current)
      undoTimer.current = null
    }
    setUndo(null)
    topZ.current = 0
    setDrawerMap(readDrawerMap(identity))
    // …and then load the NEW account's tree.
    //
    // Without this the boundary is safe but visibly broken: `bucketStore` rescopes to
    // an empty tree, the mount effect below has already run and will not run again, and
    // the tray sits empty for the rest of the tab's life. A real two-tab clickthrough
    // is what surfaced it — every unit test asserted the clearing half and was happy.
    // Skipped when logged out, exactly as the mount effect is: the tray is hidden then.
    if (isLoggedIn())
      void bucketStore.ensureFresh(true)
  }), [])

  const refresh = useCallback(() => {
    if (isLoggedIn())
      void bucketStore.ensureFresh(true)
  }, [])

  // SWR: paint from the shared cache instantly (it survives a same-tab navigation), and
  // revalidate only when stale — no full-tree refetch on every page nav. Skipped when
  // logged out (the tray is hidden anyway).
  useEffect(() => {
    if (isLoggedIn())
      void bucketStore.ensureFresh()
  }, [])

  // ── multi-drawer actions ──────────────────────────────────────────────────────
  const openDrawer = useCallback((bucketId: string) => {
    setOpenDrawers((prev) => {
      const z = ++topZ.current
      if (prev.some(d => d.bucketId === bucketId)) // already open → focus (no duplicate)
        return prev.map(d => (d.bucketId === bucketId ? { ...d, z } : d))
      return [...prev, { bucketId, z }]
    })
  }, [])

  const focusDrawer = useCallback((bucketId: string) => {
    setOpenDrawers((prev) => {
      const cur = prev.find(d => d.bucketId === bucketId)
      if (!cur || cur.z === topZ.current) // already on top → no state churn
        return prev
      const z = ++topZ.current
      return prev.map(d => (d.bucketId === bucketId ? { ...d, z } : d))
    })
  }, [])

  const closeDrawer = useCallback((bucketId: string) => {
    setOpenDrawers(prev => prev.filter(d => d.bucketId !== bucketId))
  }, [])

  const closeAllDrawers = useCallback(() => setOpenDrawers([]), [])

  const moveDrawer = useCallback((bucketId: string, pos: DrawerPos) => {
    setDrawerMap((prev) => {
      const next = { ...prev, [bucketId]: pos }
      try {
        // Read the identity HERE, not from a closure: the drag that produced this
        // position may have started before an account change landed, and the write
        // must go to whoever is current at the moment it happens.
        localStorage.setItem(drawersKey(getAuthIdentity()), JSON.stringify(next))
      }
      catch { /* quota / SSR — in-memory only */ }
      return next
    })
  }, [])

  const drawerPosFor = useCallback((bucketId: string) => drawerMapRef.current[bucketId] ?? null, [])
  const openIds = useMemo(() => new Set(openDrawers.map(d => d.bucketId)), [openDrawers])
  const isDrawerOpen = useCallback((bucketId: string) => openIds.has(bucketId), [openIds])

  const leaves = useMemo(
    () => bucketsToLeaves(buckets, { order: design.order, treeDepth: design.treeDepth }),
    [buckets, design.order, design.treeDepth],
  )

  const flatBuckets = useMemo(() => {
    const out: BoardBucket[] = []
    const walk = (bs: BoardBucket[]) => bs.forEach((b) => {
      out.push(b)
      walk(b.children)
    })
    walk(buckets)
    return out
  }, [buckets])

  const bucketById = useCallback((id: string) => flatBuckets.find(b => b.id === id), [flatBuckets])

  // Drop drawers + edit mode whenever the underlying bucket vanishes (deleted
  // elsewhere) so a stale id can never render an empty drawer.
  useEffect(() => {
    setOpenDrawers(prev => prev.filter(d => flatBuckets.some(b => b.id === d.bucketId)))
  }, [flatBuckets])

  const showUndo = useCallback((u: UndoState) => {
    if (undoTimer.current)
      clearTimeout(undoTimer.current)
    setUndo(u)
    undoTimer.current = setTimeout(() => setUndo(null), 6000)
  }, [])

  const dropExternalAlbum = useCallback(async (bucketId: string, albumId: string, title: string) => {
    // Read the live shared tree at action time. A same-tab navigation or another
    // island may have refreshed it since this provider rendered.
    const target = findBucket(bucketStore.getTree(), bucketId)
    if (!target || !isManualAddTarget(target))
      return
    try {
      const label = await completeExternalAlbumDrop(target, albumId, title, {
        addAlbum: addBucketItem,
        expandArtists: expandSourceArtists,
        expandTracks: expandAlbumTracks,
      })
      if (label)
        showUndo({ label })
      // Every branch writes past the shared SWR tree. Reconcile Pocket and any
      // mounted member board to the server response after the copy/expansion.
      void bucketStore.ensureFresh(true)
    }
    catch {
      showUndo({ label: '담지 못했어요' })
    }
  }, [showUndo])

  const dropExternalTrack = useCallback(async (bucketId: string, track: { trackId: string, albumId: string | null, title: string }) => {
    const target = findBucket(bucketStore.getTree(), bucketId)
    if (!target || !isManualAddTarget(target))
      return
    try {
      const label = await completeExternalTrackDrop(target, track, {
        addTrack: addBucketTrack,
        expandArtists: expandSourceArtists,
        queueTrack: addBucketPlayback,
      })
      if (label)
        showUndo({ label })
      const refreshed = bucketStore.ensureFresh(true)
      if (target.type === PLAYBACK_TYPE)
        void refreshed.then(() => playbackSession.onDropped())
    }
    catch {
      showUndo({ label: '담지 못했어요' })
    }
  }, [showUndo])

  const removeItem = useCallback(async (bucketId: string, itemId: string, albumId: string | null, title: string) => {
    // Read before the delete: the row takes the memo and flags with it.
    const row = findBucket(bucketStore.getTree(), bucketId)?.albums.find(a => a.itemId === itemId)
    await deleteBucketItem(bucketId, itemId)
    void bucketStore.ensureFresh(true)
    // Undo re-adds by album_id, which only exists for album members. A non-album row
    // can't be re-added through the album path, so its removal stands — offer no undo
    // (no `run`, no 되돌리기 button) rather than a button that silently no-ops.
    const restore = async (id: string) => {
      const retry = () => restore(id)
      try {
        const { details } = await restoreAlbumItem(bucketId, { ...row, albumId: id })
        void bucketStore.ensureFresh(true)
        if (details === 'failed')
          showUndo({ label: '메모를 되돌리지 못했어요. 다시 시도해 주세요.', run: retry })
        else if (details === 'kept')
          showUndo({ label: '이미 담겨 있어요' })
      }
      catch {
        showUndo({ label: '되돌리지 못했어요. 다시 시도해 주세요.', run: retry })
      }
    }
    showUndo(albumId ?
      { label: `${title} 뺐어요`, run: () => restore(albumId) } :
      { label: `${title} 뺐어요` })
  }, [showUndo])

  const reorderBucket = useCallback(async (draggedId: string, targetId: string, place: 'before' | 'after') => {
    // The shared store's tree has only roots at the top level. Tray reorder operates on
    // those roots (the common flat case); a non-root chip is a no-op so we never
    // accidentally reparent it. Read the LIVE tree, not a render closure.
    const optimistic = reorderedRoots(bucketStore.getTree(), draggedId, targetId, place)
    if (!optimistic || optimistic.toIndex === optimistic.fromIndex)
      return
    const endMutation = bucketStore.beginStructuralMutation()
    bucketStore.setTree(optimistic.tree) // optimistic — every island sees it
    try {
      // a root's parent_id is null; keep it at root, new position.
      await bucketStore.enqueueStructuralMutation(
        async ({ tree, commitTree }) => {
          const replayed = reorderedRoots(tree, draggedId, targetId, place)
          if (!replayed)
            return
          const serverTree = await moveBucket(draggedId, null, replayed.toIndex)
          commitTree(serverTree)
        },
        tree => reorderedRoots(tree, draggedId, targetId, place)?.tree ?? tree,
      )
      // The optimistic splice already represents this write. A whole-tree response
      // may predate a later mutation, so success never reapplies it (same as BucketBoard).
    }
    catch {
      endMutation()
      void bucketStore.ensureFresh(true) // revert to the server's truth
      return
    }
    endMutation()
  }, [])

  const deleteBucket = useCallback(async (bucketId: string) => {
    closeDrawer(bucketId)
    const snapshot = bucketStore.getTree()
    if (!findBucket(snapshot, bucketId))
      return
    const endMutation = bucketStore.beginStructuralMutation()
    bucketStore.setTree(pruneBucket(snapshot, bucketId)) // optimistic — every island
    try {
      await bucketStore.enqueueStructuralMutation(
        async ({ tree, commitTree }) => {
          await apiDeleteBucket(bucketId)
          commitTree(pruneBucket(tree, bucketId))
        },
        tree => pruneBucket(tree, bucketId),
      )
    }
    catch {
      endMutation()
      void bucketStore.ensureFresh(true)
      showUndo({ label: '버킷을 삭제하지 못했어요' })
      return
    }
    endMutation()
  }, [closeDrawer, showUndo])

  const runUndo = useCallback(() => {
    const u = undo
    setUndo(null)
    if (u?.run)
      void u.run()
  }, [undo])

  const value = useMemo<PocketContextValue>(() => ({
    design,
    leaves,
    loading,
    error,
    refresh,
    open,
    setOpen,
    openDrawers,
    openDrawer,
    focusDrawer,
    closeDrawer,
    closeAllDrawers,
    moveDrawer,
    drawerPosFor,
    isDrawerOpen,
    editMode,
    setEditMode,
    bucketById,
    dropExternalAlbum,
    dropExternalTrack,
    removeItem,
    reorderBucket,
    deleteBucket,
    undo,
    runUndo,
  }), [
    design,
leaves,
loading,
error,
refresh,
open,
    openDrawers,
openDrawer,
focusDrawer,
closeDrawer,
closeAllDrawers,
moveDrawer,
drawerPosFor,
isDrawerOpen,
    editMode,
bucketById,
dropExternalAlbum,
dropExternalTrack,
removeItem,
reorderBucket,
deleteBucket,
undo,
runUndo,
  ])

  return <PocketContext.Provider value={value}>{children}</PocketContext.Provider>
}
