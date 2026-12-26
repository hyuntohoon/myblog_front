// Member dashboard — 평론 tab. Reviews are REAL (built server-side from the
// blog content collection, passed in as props). Type filter + sort; uniform
// card height across types. Delete archives the post via DELETE /api/posts/{id}
// (soft, status='archived') — the backend also un-publishes the static MDX, so
// the review is durably removed from the site and restorable from the 작성
// editor (FEAT-member-dashboard D21, soft variant). Needs the review's `postId`
// (frontmatter); the confirm dialog is portalled to <body> so it overlays the
// full viewport regardless of the tab's transform/stacking context.
import type { DetailTarget, MemberReview, MemberReviewType } from '@lib/member'
import type { BoardBucket } from '@lib/buckets'
import type { ResearchStatus } from '@lib/research'
import { useEffect, useMemo, useState } from 'react'
import { openAlbum } from '@lib/entityEvents'
import { reviewHref } from '@lib/entityLinks'
import { bucketStore, useBucketStore } from '@lib/pocketBuckit/bucketStore'
import { fetchResearchStatusBatch } from '@lib/research'
import { createPortal } from 'react-dom'
import { REVIEW_TYPES } from '@lib/member'
import { archivePost, listDrafts, readErrorDetail } from '../../scripts/write/api'
import type { PostListItem } from '../../scripts/write/api'
import { boardTabHref } from './dashboardLinks'
import { ReviewCandidates } from './ReviewCandidates'
import { AlbumArt, SectionTitle, Seg, Stars } from './ui'

type TypeFilter = '전체' | MemberReviewType
type SortKey = 'recent' | 'score'

function fmtDate(iso: string): string {
  const d = new Date(iso)
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`
}

// FEAT-bucket-identity Direction B — the dashboard tabs are URL-driven (?tab=<id>,
// see MemberProfile's selectTab). There is no popstate bridge from a raw URL
// change back into React state, so the review→bucket reverse link NAVIGATES to
// the board tab (MemberProfile then re-reads its initial tab from the param on
// the next load). Self-only by construction: ReviewsTab only mounts inside the
// self-dashboard (MemberProfile gates it behind the authed self check), so this
// never appears on a public /review/{slug} or another member's page.
// The href builder moved to ./dashboardLinks — two later copies of it got the
// param handling wrong (entrance audit 2026-08-02), so there is now one.

function ReviewCard({ r, onOpen, onDelete, bucketName, hasResearch, boardHref }: { r: MemberReview, onOpen: (t: DetailTarget) => void, onDelete: (r: MemberReview) => void, bucketName?: string, hasResearch: boolean, boardHref: string }) {
  const isColumn = r.type === '칼럼'
  // Runtime album-review rows (member self-dashboard, merge PR2) have no MDX
  // post behind them: slug '' + no postId. Their actions degrade — 보기 opens
  // the app-wide album overlay instead of /review/{slug}, 수정/삭제 (post
  // editor / archive) are hidden. Build-time rows keep the PR1 behavior.
  const hasPost = r.slug !== ''
  const albumId = r.albumIds[0]
  const clickable = !isColumn
  const open = () => {
    if (!clickable)
      return
    if (!hasPost && albumId) {
      openAlbum({ albumId, title: r.album, artist: r.artist || undefined, cover: r.cover })
      return
    }
    onOpen({ album: r.album, artist: r.artist, genre: r.genre, year: r.year, rating: r.rating, track: r.type === '트랙 리뷰' ? r.album : undefined })
  }
  return (
    <article className="panel" style={{ padding: 16, display: 'flex', gap: 16, background: 'var(--color-bg)' }}>
      <div onClick={open} style={{ cursor: clickable ? 'pointer' : 'default', flex: '0 0 auto', width: 92 }}><AlbumArt url={r.cover} label={r.album} /></div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="meta" style={{ marginBottom: 4, display: 'flex', gap: 8, alignItems: 'center' }}>
          <span style={{ color: isColumn ? 'var(--color-accent)' : 'var(--color-faded)' }}>{r.type}</span>
          <span>
·
{fmtDate(r.date)}
          </span>
        </div>
        <div className="mono" style={{ fontSize: 'var(--text-xs)', fontWeight: 500, letterSpacing: '0.1em', textTransform: 'uppercase', marginBottom: 3, color: isColumn ? 'var(--color-faded)' : 'var(--color-text)' }}>{isColumn ? '에세이' : r.artist || '아티스트 미상'}</div>
        <h3
	onClick={open}
	className="serif italic"
	style={{ fontSize: 21, fontWeight: 500, letterSpacing: '-.01em', lineHeight: 1.2, margin: 0, cursor: clickable ? 'pointer' : 'default', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', height: '2.4em' }}
        >
          {r.album}
          {r.year != null && (
<span className="mono" style={{ fontSize: 'var(--text-xs)', color: 'var(--color-faded)', fontStyle: 'normal', whiteSpace: 'nowrap' }}>
{' '}
(
{r.year}
)
</span>
)}
        </h3>
        <p className="serif" style={{ margin: '8px 0 12px', fontSize: 14, color: 'var(--color-subtle)', lineHeight: 1.6, textWrap: 'pretty', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', height: '3.2em' }}>{r.excerpt}</p>
        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 14, borderTop: '1px solid var(--color-border)', paddingTop: 12 }}>
          {r.rating != null ? <Stars score={r.rating} size={16} /> : <span className="mono" style={{ fontSize: 'var(--text-xs)', color: 'var(--color-faded)', letterSpacing: '.08em', textTransform: 'uppercase' }}>칼럼</span>}
          {/* FEAT-bucket-identity Direction B — reverse link to the source bucket /
              research note (self-dashboard only). Quiet chips; both navigate to the
              board tab where the album's cover + research panel live. */}
          {(bucketName || hasResearch) && (
            <div style={{ display: 'flex', gap: 6 }}>
              {bucketName && <a href={boardHref} className="chip" title={`버킷 · ${bucketName}`} style={{ textDecoration: 'none' }}>버킷</a>}
              {hasResearch && <a href={boardHref} className="chip" title="조사 노트 보기" style={{ textDecoration: 'none' }}>조사 노트</a>}
            </div>
          )}
          {/* Keep 보기/수정/삭제 together: right-aligned on a wide row, and on a narrow
              phone the whole group wraps below the rating instead of pushing 삭제
              off-screen (it clipped past the viewport at <=360px). */}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginLeft: 'auto' }}>
            {hasPost ?
              <a href={reviewHref(r.slug)} className="chip" style={{ textDecoration: 'none' }}>보기</a> :
              albumId && <button type="button" className="chip" onClick={open}>보기</button>}
            {r.postId && (
              <a href={`/write?id=${r.postId}`} className="chip" style={{ textDecoration: 'none' }}>수정</a>
            )}
            {hasPost && <button type="button" className="chip" onClick={() => onDelete(r)} style={{ borderColor: 'color-mix(in srgb, var(--color-accent) 35%, var(--color-border))' }}>삭제</button>}
          </div>
        </div>
      </div>
    </article>
  )
}

/**
 * Draft review card (FEAT-member-dashboard-realdata Goal 1). Drafts are DB-only
 * (never committed as MDX), so they can't come from the build-time review list;
 * we fetch them at runtime. Clicking continues the draft in the editor (?id=).
 */
function DraftCard({ d }: { d: PostListItem }) {
  return (
    <a href={`/write?id=${d.id}`} className="panel" style={{ padding: 14, display: 'flex', gap: 14, alignItems: 'center', textDecoration: 'none', background: 'var(--color-bg)', borderStyle: 'dashed' }}>
      <div style={{ flex: '0 0 auto', width: 56 }}><AlbumArt url={d.album_cover_url ?? null} label={d.title || '초안'} /></div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="meta" style={{ marginBottom: 5, display: 'flex', gap: 8, alignItems: 'center' }}>
          <span className="mono" style={{ fontSize: 'var(--text-3xs)', fontWeight: 600, letterSpacing: '.1em', textTransform: 'uppercase', color: 'var(--color-accent)', border: '1px solid var(--color-accent)', borderRadius: 2, padding: '1px 5px' }}>초안</span>
          {d.posted_date && <span>{fmtDate(d.posted_date)}</span>}
        </div>
        <div className="serif italic" style={{ fontSize: 17, fontWeight: 500, lineHeight: 1.2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{d.title || '제목 없음'}</div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 5 }}>
          {d.rating != null ? <Stars score={d.rating} size={13} /> : <span className="meta" style={{ textTransform: 'none', letterSpacing: 0 }}>평점 미정</span>}
          <span className="mono" style={{ marginLeft: 'auto', fontSize: 'var(--text-xs)', color: 'var(--color-subtle)', letterSpacing: '.06em', textTransform: 'uppercase' }}>이어쓰기 →</span>
        </div>
      </div>
    </a>
  )
}

export function ReviewsTab({ reviews, onOpen }: { reviews: MemberReview[], onOpen: (t: DetailTarget) => void }) {
  const [list, setList] = useState(reviews)
  // For owner reviews, `reviews` is stable build-time data (this effect is a no-op
  // re-set of the same reference). On the member self-dashboard (merge PR2)
  // the list arrives async AFTER mount (owner JSON fetch / public feed) — sync
  // it in. Reference-keyed, so local deletes (setList filter) aren't clobbered
  // by parent re-renders with the unchanged array.
  useEffect(() => {
    setList(reviews)
  }, [reviews])
  const [type, setType] = useState<TypeFilter>('전체')
  const [sort, setSort] = useState<SortKey>('recent')
  const [pending, setPending] = useState<MemberReview | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  // Goal 1: the author's in-progress drafts (runtime, Cognito-gated). Hidden when none.
  const [drafts, setDrafts] = useState<PostListItem[]>([])
  useEffect(() => {
    let on = true
    listDrafts().then(d => on && setDrafts(d)).catch(() => { /* leave empty */ })
    return () => {
      on = false
    }
  }, [])

  // FEAT-bucket-identity Direction B — reverse link: review → source bucket +
  // research note. Both joins are client-side and self-only (ReviewsTab mounts
  // only inside the self-dashboard). The bucket tree comes from the SHARED
  // bucketStore (read-only reuse — the board/tray's own source), ensured fresh
  // once on mount (SWR-deduped, so usually zero extra fetches); research-note
  // existence is album-keyed, resolved by ONE batched /api/research/status GET
  // over the reviews' album ids. Any failure is quiet — the chips just stay
  // hidden, never blocking the list.
  const { tree } = useBucketStore()
  useEffect(() => {
    bucketStore.ensureFresh().catch(() => { /* quiet — reverse-link chips stay hidden */ })
  }, [])
  const { postBucketName, albumBucketName } = useMemo(() => {
    const postBucketName = new Map<string, string>()
    const albumBucketName = new Map<string, string>()
    if (tree) {
      const walk = (b: BoardBucket): void => {
        for (const a of b.albums) {
          if (a.postId != null && !postBucketName.has(a.postId))
            postBucketName.set(a.postId, b.name)
          if (a.albumId != null && !albumBucketName.has(a.albumId))
            albumBucketName.set(a.albumId, b.name)
        }
        b.children.forEach(walk)
      }
      tree.forEach(walk)
    }
    return { postBucketName, albumBucketName }
  }, [tree])
  const reviewAlbumIds = useMemo(() => {
    const ids = new Set<string>()
    for (const r of list) {
      for (const id of r.albumIds) {
        if (id)
          ids.add(id)
}
}
    return [...ids]
  }, [list])
  const [researchStatus, setResearchStatus] = useState<Record<string, ResearchStatus>>({})
  useEffect(() => {
    let alive = true
    fetchResearchStatusBatch(reviewAlbumIds)
      .then(m => alive && setResearchStatus(m))
      .catch(() => { /* quiet — research chip stays hidden */ })
    return () => {
      alive = false
    }
  }, [reviewAlbumIds])
  const boardHref = useMemo(() => boardTabHref(), [])

  let view = type === '전체' ? list.slice() : list.filter(r => r.type === type)
  view = view.sort((a, b) => (sort === 'score' ? (b.rating ?? -1) - (a.rating ?? -1) : new Date(b.date).getTime() - new Date(a.date).getTime()))

  const closeDialog = () => {
    if (busy)
      return
    setPending(null)
    setErr(null)
  }

  const confirmDel = async () => {
    if (pending == null)
      return
    if (!pending.postId) {
      setErr('이 평론에는 연결된 글 ID가 없어 삭제할 수 없습니다.')
      return
    }
    setBusy(true)
    setErr(null)
    const { slug, postId } = pending
    const res = await archivePost(postId)
    if (res.ok) {
      setList(l => l.filter(r => r.slug !== slug))
      setBusy(false)
      setPending(null)
    }
    else {
      setErr(await readErrorDetail(res, '삭제에 실패했습니다. 잠시 후 다시 시도해 주세요.'))
      setBusy(false)
    }
  }

  return (
    <div>
      {/* Step 2 — the tab reads as one pipeline: 표시해 둔 것 → 쓰는 중 → 발행된 것. */}
      <ReviewCandidates />
      {drafts.length > 0 && (
        <div style={{ marginBottom: 30 }}>
          <SectionTitle kicker={`${drafts.length}개`} title="작성 중인 초안" />
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px,1fr))', gap: 12 }}>
            {drafts.map(d => <DraftCard key={d.id} d={d} />)}
          </div>
        </div>
      )}
      <SectionTitle
	kicker={`${view.length}편`}
	title="내가 쓴 평론"
	right={<Seg value={sort} onChange={v => setSort(v as SortKey)} options={[{ v: 'recent', label: '최신' }, { v: 'score', label: '평점' }]} />}
      />
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 20 }}>
        {REVIEW_TYPES.map(g => <span key={g} className="chip" data-on={type === g} onClick={() => setType(g as TypeFilter)}>{g}</span>)}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {view.map((r) => {
          // Match priority: item postId === review postId (canonical), else an
          // album-id shared with any bucket item. Research note = album-keyed
          // status 'done' (a note was produced).
          let bucketName: string | undefined
          if (r.postId && postBucketName.has(r.postId)) {
            bucketName = postBucketName.get(r.postId)
}
          else {
            const aid = r.albumIds.find(id => albumBucketName.has(id))
            if (aid)
              bucketName = albumBucketName.get(aid)
          }
          const hasResearch = r.albumIds.some(id => researchStatus[id] === 'done')
          return (
            <ReviewCard
	key={r.slug || r.albumIds[0] || `${r.album}|${r.date}`}
	r={r}
	onOpen={onOpen}
	onDelete={setPending}
	bucketName={bucketName}
	hasResearch={hasResearch}
	boardHref={boardHref}
            />
          )
        })}
        {view.length === 0 && <div className="panel" style={{ padding: 40, textAlign: 'center' }}><span className="meta">평론 없음</span></div>}
      </div>
      {pending != null && typeof document !== 'undefined' && createPortal(
        <div className="scrim" style={{ justifyContent: 'center', alignItems: 'center' }} onClick={closeDialog}>
          <div className="panel" onClick={e => e.stopPropagation()} style={{ background: 'var(--color-bg)', padding: 24, maxWidth: 360, width: '90%', animation: 'lf-rise .2s both' }}>
            <div className="kicker" style={{ color: 'var(--color-accent)', marginBottom: 8 }}>평론 삭제</div>
            <p className="serif" style={{ fontSize: 16, margin: '0 0 6px', lineHeight: 1.5 }}>이 평론을 삭제할까요?</p>
            <p className="mono" style={{ fontSize: 'var(--text-xs)', margin: '0 0 18px', color: 'var(--color-faded)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{pending.album}</p>
            {err != null && <p className="meta" style={{ margin: '0 0 14px', textTransform: 'none', letterSpacing: 0, color: 'var(--color-accent)' }}>{err}</p>}
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button type="button" className="btn" onClick={closeDialog} disabled={busy}>취소</button>
              <button type="button" className="btn btn-accent" onClick={confirmDel} disabled={busy}>{busy ? '삭제 중…' : '삭제'}</button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  )
}
