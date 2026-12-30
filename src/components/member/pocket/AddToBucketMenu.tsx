// FEAT-pocket-buckit Step 5 — the non-drag "Add to bucket" affordance (the WCAG
// 2.5.7 PRIMARY path; DnD onto the tray stays deferred). Given an `AddTarget`
// (an album OR — FEAT-pocket-buckit Step 6 — a track), it adds a non-destructive
// membership to a chosen leaf bucket with a bucket-local Undo.
//
// SELF-CONTAINED BY DESIGN: it can be mounted on member pages, the home resume
// banner, or a public drop source (the review hero album + per-track adder).
// member.css (the .bps-*/.lf-* sheet styles) is NOT loaded outside the dashboard, so
// this component brings its own portal sheet + toast styled with only the GLOBAL
// color tokens — never reusing BucketPickerSheet, which would render unstyled off
// the member pages.
//
// Auth split: when logged out there are no buckets and every write is 401/403, so
// it opens the in-site LoginIntentSheet (front UI/UX audit S5 — it used to jump
// straight to the hosted UI); picking a provider there parks a thin pending-intent
// (album, track or review) and hands off to Cognito PKCE; the layout-mounted `PostLoginResume` completes the add wherever the
// callback lands (see lib/postLoginIntent.ts). It used to say "the home resume",
// which had not been true since the callback started returning to the page the
// visitor was on — FIX-auth-identity-lifecycle Step 2.
import type { IdentityProvider } from '@lib/auth'
import type { BoardBucket, SnapshotCapture } from '@lib/buckets'
import type { CSSProperties, ReactNode } from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { LoginIntentSheet } from '@components/auth/LoginIntentSheet'
import { goLogin, isLoggedIn } from '@lib/auth'
import { addBucketItem, addBucketPlayback, addBucketReview, addBucketSnapshot, addBucketTrack, deleteBucketItem, expandAlbumTracks, isManualAddTarget, listBuckets, PLAYBACK_TYPE } from '@lib/buckets'
import { bucketStore } from '@lib/pocketBuckit/bucketStore'
import { playbackSession } from '@lib/playback/session'
import { writePostLoginIntent } from '@lib/postLoginIntent'
import { useDismissable } from '@lib/useDismissable'

// What to add: an album (default, back-compat), a track (FEAT-pocket-buckit
// Step 6), or — member authoring follow-on — a review / an analysis snapshot.
// A tagged union so each kind carries exactly its own target. A track picker
// additionally offers a queue mode (item_type='playback', duplicate-allowed),
// so 'playback' is not a separate AddTarget kind. For review/snapshot the title
// doubles as the note caption the tile renders (mapItem's noteTitle).
export type AddTarget =
	| { itemType?: 'album', albumId: string, title: string } |
	{ itemType: 'track', trackId: string, title: string } |
	{ itemType: 'review', reviewTargetId: string, title: string } |
	{ itemType: 'snapshot', snapshot: SnapshotCapture, title: string }

interface FlatBucket { id: string, name: string, depth: number, type: string }

// Flatten the tree to a depth-tagged list. The Spotify-library mirror is not a
// manual add target (it's sync-owned), so its subtree is skipped. `type` rides
// along so pick() can route an album drop the same way boardDnd.ts's drag path
// already does — the Playback Bucket holds tracks, not albums (FEAT-playback-bucket-player
// Step 8: this is the non-drag peer of that routing, not a new rule).
function flatten(buckets: BoardBucket[], depth: number, out: FlatBucket[]) {
  for (const b of buckets) {
    if (!isManualAddTarget(b))
      continue
    out.push({ id: b.id, name: b.name, depth, type: b.type })
    flatten(b.children, depth + 1, out)
  }
}

/**
 * Does the server take this target into a bucket of this type? An artist bucket holds
 * artists only; the Playback Bucket takes an album (expanded) or a track sent as a queue entry.
 */
function accepts(bucketType: string, item: AddTarget, asQueue: boolean): boolean {
  if (bucketType === 'artist')
    return false
  if (bucketType === PLAYBACK_TYPE)
    return item.itemType === 'album' || item.itemType === undefined || (item.itemType === 'track' && asQueue)
  return true
}

interface ToastState { label: string, undo: (() => void) | null }

const SCRIM: CSSProperties = { position: 'fixed', inset: 0, zIndex: 96, background: 'rgba(20,20,20,.32)', display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }
const SHEET: CSSProperties = { width: 'min(440px, 94vw)', maxHeight: '62vh', overflowY: 'auto', overscrollBehavior: 'contain', background: 'var(--color-bg)', borderRadius: '12px 12px 0 0', border: '1px solid var(--color-border)', borderBottom: 'none', boxShadow: '0 -8px 30px rgba(26,26,26,.22)', padding: '14px 14px 22px' }
const ITEM: CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, width: '100%', textAlign: 'left', padding: '11px 12px', background: 'none', border: 'none', borderRadius: 7, cursor: 'pointer', color: 'var(--color-text)', fontSize: 14 }
const TOAST: CSSProperties = { position: 'fixed', left: '50%', bottom: 28, transform: 'translateX(-50%)', zIndex: 101, display: 'flex', alignItems: 'center', gap: 14, background: 'var(--color-text)', color: 'var(--color-bg)', borderRadius: 6, padding: '10px 16px', fontSize: 13, boxShadow: '0 6px 22px rgba(26,26,26,.28)' }

export function AddToBucketMenu({ item, label = '버킷에 담기', autoOpen = false, onResolved, render }: {
  item: AddTarget
  label?: string
  /** open the picker immediately on mount — used by the post-login home resume. */
  autoOpen?: boolean
  /**
   * Fired when this menu has nothing left to show: the sheet is cancelled, or the result
   * toast is gone. Hosts unmount the menu on it, and the toast lives inside the menu.
   */
  onResolved?: () => void
  /** custom trigger; defaults to a small bordered "버킷에 담기" button. */
  render?: (p: { open: () => void, busy: boolean }) => ReactNode
}) {
  const [tree, setTree] = useState<BoardBucket[] | null>(null)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [loginOpen, setLoginOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [toast, setToast] = useState<ToastState | null>(null)
  // Track-only queue mode: pick() posts item_type='playback' (duplicate-allowed
  // queue entry) instead of 'track'. Reset on every open so a fresh sheet always
  // starts in the default collection mode.
  const [asQueue, setAsQueue] = useState(false)
  const busy = useRef(false)
  const sheetRef = useRef<HTMLDivElement>(null)
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Flatten the union to primitives so `open`/`pick` stay referentially stable
  // (the autoOpen effect depends on `open`'s identity — a fresh `item` object each
  // render must not re-fire it). Exactly one target is set per kind. The snapshot
  // capture object rides a ref for the same reason (its identity changes per render
  // but its content is only read inside pick()).
  const title = item.title
  const isTrack = item.itemType === 'track'
  const trackId = item.itemType === 'track' ? item.trackId : undefined
  const reviewTargetId = item.itemType === 'review' ? item.reviewTargetId : undefined
  const isSnapshot = item.itemType === 'snapshot'
  const albumId = item.itemType === 'album' || item.itemType === undefined ? item.albumId : undefined
  const snapshotRef = useRef<SnapshotCapture | null>(null)
  snapshotRef.current = item.itemType === 'snapshot' ? item.snapshot : null

  const onResolvedRef = useRef(onResolved)
  onResolvedRef.current = onResolved
  const closeToast = useCallback(() => {
    if (toastTimer.current)
      clearTimeout(toastTimer.current)
    toastTimer.current = null
    setToast(null)
    onResolvedRef.current?.()
  }, [])
  const mounted = useRef(true)
  const showToast = useCallback((t: ToastState) => {
    // An add can settle after its host unmounted the menu; its toast must not go on to
    // resolve whatever that host shows next.
    if (!mounted.current)
      return
    if (toastTimer.current)
      clearTimeout(toastTimer.current)
    setToast(t)
    toastTimer.current = setTimeout(closeToast, 6000)
  }, [closeToast])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (toastTimer.current)
        clearTimeout(toastTimer.current)
    }
  }, [])

  const open = useCallback(() => {
    // Anonymous: explain first (LoginIntentSheet); never attempts a write that
    // would 401/403. The intent is parked only once a provider is chosen, so
    // dismissing the sheet leaves nothing for `PostLoginResume` to pick up.
    if (!isLoggedIn()) {
      setLoginOpen(true)
      return
    }
    setAsQueue(false)
    setLoading(true)
    listBuckets()
      .then((t) => {
        setTree(t)
        setSheetOpen(true)
      })
      .catch(() => showToast({ label: '버킷을 불러오지 못했어요', undo: null }))
      .finally(() => setLoading(false))
  }, [trackId, albumId, reviewTargetId, title, showToast])

  // resume / explicit auto-open. `open` is a stable useCallback, so this runs once
  // (on mount when autoOpen is set); the intent is already single-drained upstream.
  useEffect(() => {
    if (autoOpen)
      open()
  }, [autoOpen, open])

  // Park the intent + hand off to Cognito PKCE; `PostLoginResume` finishes the add
  // after sign-in. A snapshot has no intent path (logged-in-only surface + a frozen
  // payload is not a thin descriptor) — it just routes to login.
  const loginWith = useCallback((idp: IdentityProvider | undefined) => {
    if (trackId)
      writePostLoginIntent({ kind: 'bucket-add', itemType: 'track', trackId, title })
    else if (reviewTargetId)
      writePostLoginIntent({ kind: 'bucket-add', itemType: 'review', reviewTargetId, title })
    else if (albumId)
      writePostLoginIntent({ kind: 'bucket-add', itemType: 'album', albumId, title })
    void goLogin(false, idp)
  }, [trackId, albumId, reviewTargetId, title])

  const closeLogin = useCallback(() => setLoginOpen(false), [])

  const cancel = useCallback(() => {
    setSheetOpen(false)
    onResolved?.()
  }, [onResolved])

  // The picker is often opened above another dismissable (album detail,
  // lyrics, etc.). Register the portal as the top layer so focus and Escape
  // stay in this sheet until it closes instead of acting on the host behind it.
  useDismissable(sheetOpen && tree !== null, cancel, sheetRef, { lockScroll: true })

  const pick = useCallback(async (bucketId: string, bucketType: string) => {
    if (busy.current)
      return
    busy.current = true
    try {
      // FEAT-playback-bucket-player Step 8: the non-drag peer of boardDnd.ts's
      // `routeAlbumDrop` PLAYBACK_TYPE branch. An album can't be a single-row add
      // there either (the backend 400s — the queue holds tracks); it expands into
      // the album's tracks instead. Mirrors BucketBoard.tsx's `expandAlbumTracks`
      // op verbatim: refresh, then let the session notice the new tail, no Undo
      // (there is no bulk-delete endpoint for an N-row expansion).
      if (albumId && bucketType === PLAYBACK_TYPE) {
        const addedTracks = await expandAlbumTracks(bucketId, albumId)
        setSheetOpen(false)
        if (addedTracks.length === 0) {
          showToast({ label: '이 앨범은 아직 곡 정보가 없어요', undo: null })
        }
        else {
          void bucketStore.ensureFresh(true).then(() => playbackSession.onDropped())
          showToast({ label: `${addedTracks.length}곡을 대기열에 담았어요`, undo: null })
        }
        return
      }
      // One branch per kind; review/snapshot seed `note` with the title so the
      // board/tray tile renders a caption (they carry no display brief).
      const { item: added, conflict } = trackId ?
        (asQueue ? await addBucketPlayback(bucketId, trackId) : await addBucketTrack(bucketId, trackId)) :
        reviewTargetId ?
          await addBucketReview(bucketId, reviewTargetId, title) :
          snapshotRef.current ?
            await addBucketSnapshot(bucketId, snapshotRef.current, title) :
            await addBucketItem(bucketId, albumId!)
      setSheetOpen(false)
      if (conflict) {
        showToast({ label: '이미 담겨 있어요', undo: null })
      }
      else if (added) {
        // The menu writes past the shared bucketStore (SWR, 5-min window) — force a
        // revalidate so the board/tray islands show the new member now, not on the
        // next stale-window expiry. Fire-and-forget; the toast already confirmed.
        const refreshed = bucketStore.ensureFresh(true)
        if (asQueue)
          void refreshed.then(() => playbackSession.onDropped())
        showToast({
          label: `${title} 담았어요`,
          // Best-effort restore; swallow a network failure so a failed undo can't
          // surface as an unhandled rejection (the toast already reported the add).
          undo: () => {
            deleteBucketItem(bucketId, added.itemId)
              .then(() => bucketStore.ensureFresh(true))
              .catch(() => {})
          },
        })
      }
    }
    catch {
      showToast({ label: '담지 못했어요', undo: null })
    }
    finally {
      busy.current = false
    }
  }, [trackId, albumId, reviewTargetId, asQueue, title, showToast])

  const entries: FlatBucket[] = []
  if (tree)
    flatten(tree, 0, entries)
  const targets = entries.filter(e => accepts(e.type, item, asQueue))

  return (
    <>
      {render ?
        render({ open, busy: loading }) :
        (
          <button
	type="button"
	onClick={open}
	disabled={loading}
	style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '7px 13px', fontSize: 12.5, borderRadius: 6, border: '1px solid var(--color-border)', background: 'var(--color-bg)', color: 'var(--color-text)', cursor: loading ? 'default' : 'pointer', opacity: loading ? 0.6 : 1 }}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
<line x1="12" y1="5" x2="12" y2="19" />
<line x1="5" y1="12" x2="19" y2="12" />
            </svg>
            {label}
          </button>
        )}

      {sheetOpen && tree && createPortal(
        <div style={SCRIM} onClick={cancel} role="presentation">
          <div ref={sheetRef} style={SHEET} onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="버킷 선택">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 8, padding: '0 4px' }}>
              <span style={{ fontSize: 15, fontWeight: 600, color: 'var(--color-text)' }}>
                «
                {title}
                »
                {isTrack && <span style={{ fontSize: 'var(--text-xs)', fontWeight: 500, color: 'var(--color-subtle)', fontFamily: 'var(--font-mono, monospace)' }}>{asQueue ? ' 대기열' : ' 곡'}</span>}
                {reviewTargetId && <span style={{ fontSize: 'var(--text-xs)', fontWeight: 500, color: 'var(--color-subtle)', fontFamily: 'var(--font-mono, monospace)' }}> 평론</span>}
                {isSnapshot && <span style={{ fontSize: 'var(--text-xs)', fontWeight: 500, color: 'var(--color-subtle)', fontFamily: 'var(--font-mono, monospace)' }}> 통계</span>}
                {' '}
                담기
              </span>
              <button type="button" onClick={cancel} aria-label="닫기" style={{ border: 'none', background: 'none', cursor: 'pointer', color: 'var(--color-subtle)', fontSize: 15 }}>✕</button>
            </div>
            {/* Track queue mode — 'track' de-dupes (collection), 'playback' appends a
                duplicate-allowed queue entry (D8). Sits above the bucket list so the
                choice is made before the destination. */}
            {isTrack && (
              <div role="group" aria-label="담기 방식" style={{ display: 'flex', gap: 6, margin: '0 4px 10px' }}>
                {([[false, '곡으로'], [true, '대기열로']] as const).map(([q, lbl]) => (
                  <button
	key={String(q)}
	type="button"
	aria-pressed={asQueue === q}
	onClick={() => setAsQueue(q)}
	style={{ padding: '5px 11px', fontSize: 'var(--text-xs)', borderRadius: 999, cursor: 'pointer', border: '1px solid var(--color-border)', background: asQueue === q ? 'var(--color-text)' : 'var(--color-bg)', color: asQueue === q ? 'var(--color-bg)' : 'var(--color-subtle)' }}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            )}
            {targets.length === 0 ?
              <div style={{ padding: '18px 12px', fontSize: 13, color: 'var(--color-faded)' }}>버킷이 없어요. 내 페이지에서 먼저 만들어 주세요.</div> :
              targets.map(e => (
                <button
	key={e.id}
	type="button"
	style={{ ...ITEM, paddingLeft: 12 + e.depth * 18 }}
	onClick={() => void pick(e.id, e.type)}
                >
                  {e.depth > 0 && <span style={{ color: 'var(--color-faded)', fontFamily: 'var(--font-mono, monospace)' }}>└</span>}
                  <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{e.name}</span>
                </button>
              ))}
          </div>
        </div>,
        document.body,
      )}

      <LoginIntentSheet open={loginOpen} heading="로그인하고 담기" onChoose={loginWith} onClose={closeLogin}>
        «
        {title}
        »
        {!isSnapshot && (
          <>
            <br />
            로그인하면 바로 버킷을 고를 수 있어요.
          </>
        )}
      </LoginIntentSheet>

      {toast && createPortal(
        <div style={TOAST} role="status" onClick={e => e.stopPropagation()}>
          <span>{toast.label}</span>
          {toast.undo && (
            <button
	type="button"
	onClick={() => {
                toast.undo?.()
                closeToast()
              }}
	style={{ border: 'none', background: 'none', color: 'var(--color-bg)', textDecoration: 'underline', cursor: 'pointer', fontSize: 13, padding: 0 }}
            >
              되돌리기
            </button>
          )}
        </div>,
        document.body,
      )}
    </>
  )
}
