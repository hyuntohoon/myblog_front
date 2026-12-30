import type { CSSProperties } from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useDismissable } from '../../lib/useDismissable'
import ResearchNote from '../member/ResearchNote'
import WriterChrome from './WriterChrome'
import DraftsInbox from './DraftsInbox'
import SubjectHero from './SubjectHero'
import CommandPalette from './CommandPalette'
import RecommendedTracksBlock from './RecommendedTracksBlock'
import BodyArea from './BodyArea'
import SettingsPanel from './SettingsPanel'
import PreviewView from './PreviewView'
import type { AlbumDetail, DraftPersist, SaveStatus, WriterView } from './types'
import { SECTION_LABELS } from '../../lib/sections'
import { REVIEW_TAG_LABELS } from '../../lib/tags'
import type { PostListItem } from '../../scripts/write/api'
import { fetchPostById, listDrafts, publishToGit, readErrorDetail, savePost, updatePost } from '../../scripts/write/api'
import { fetchArtistHero } from '../../scripts/write/artistApi'
import { activeDraftId, findUnsavedSlot, isSlotKey, loadDraftSlot, migrateLegacyDraft, removeDraftSlot, saveDraftSlot } from '../../scripts/write/draftStore'
import ResearchDoc from './ResearchDoc'
import { useAutoGrow } from './autoGrow'

const MUSIC = import.meta.env.PUBLIC_API_URL as string
// editor|doc split — owner-picked option D (Claude Design 2026-06-11): pane
// ratio is draggable, clamped, and persisted across sessions.
const SPLIT_KEY = 'lf_write_split'
const SPLIT_MIN = 38
const SPLIT_MAX = 70

// True above the split breakpoint (matches the CSS 1120px FAB/drawer gate).
// Starts false (also during SSR) and corrects in an effect — one early frame of
// the stacked layout on wide screens beats a hydration mismatch.
function useIsWide(): boolean {
  const [wide, setWide] = useState(false)
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1121px)')
    const sync = () => setWide(mq.matches)
    sync()
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [])
  return wide
}

function todayISO() {
  // KST wall-clock date: shift the instant so its UTC fields read as KST (robust to
  // browser TZ), then slice. A plain UTC slice gives a KST writer YESTERDAY's date
  // between 00:00 and 08:59. Mirrors ImportAnalysis.kstNow().
  return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10)
}

// Resolve a DB album id to the writer's AlbumDetail subject shape (music-API
// catalog read, unauthenticated). null on any failure — callers leave the form
// empty / keep the current subject.
async function fetchAlbumDetail(albumId: string): Promise<AlbumDetail | null> {
  try {
    const r = await fetch(`${MUSIC}/api/music/albums/${encodeURIComponent(albumId)}`)
    if (!r.ok)
      return null
    const json = await r.json() as {
      album: { id: string, title: string, cover_url: string | null, release_date: string | null, best_new?: boolean }
      artists?: Array<{ id: string, name: string }>
      tracks?: Array<{ id: string, title: string, track_no: number | null }>
    }
    return {
      id: json.album.id,
      title: json.album.title,
      cover_url: json.album.cover_url,
      release_date: json.album.release_date,
      artists: (json.artists ?? []).map(a => ({ id: a.id, name: a.name })),
      tracks: (json.tracks ?? []).map(t => ({ id: t.id, title: t.title, track_no: t.track_no })),
      kind: 'album',
      best_new: json.album.best_new ?? false,
    }
  }
  catch {
    return null
  }
}

/** The writer's content, without the bookkeeping fields. */
function contentKey({ dbPostId: _id, dbStatus: _status, unsaved: _unsaved, ...content }: Omit<DraftPersist, 'lastSaved'>): string {
  return JSON.stringify(content)
}

function nowTime() {
  const d = new Date()
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

// Which per-album draft slot seeds the editor on mount: an explicit ?album=
// target, else the last-active slot. ?id= (DB edit mode) starts blank here and
// loads from the server below. SSR-safe — window/localStorage are guarded, and
// older drafts (dead keys like bestNew/genre) are dropped by Partial<DraftPersist>.
function initialDraft(): Partial<DraftPersist> {
  try {
    migrateLegacyDraft()
    const params = new URLSearchParams(window.location.search)
    if (params.get('id'))
      return {}
    const albumParam = params.get('album')
    if (albumParam)
      return loadDraftSlot(albumParam)
    return loadDraftSlot(activeDraftId())
  }
  catch {
    return {}
  }
}

function TitleArea({ headline, setHeadline, dek, setDek, dim }: {
  headline: string
  setHeadline: (v: string) => void
  dek: string
  setDek: (v: string) => void
  dim: boolean
}) {
  const titleRef = useAutoGrow(headline)
  const dekRef = useAutoGrow(dek)
  return (
    <div className={`title-area${dim ? ' is-dim' : ''}`}>
      <textarea
	ref={titleRef}
	className="title-input"
	rows={1}
	placeholder="제목"
	aria-label="제목"
	value={headline}
	onChange={e => setHeadline(e.target.value)}
	spellCheck={false}
      />
      <textarea
	ref={dekRef}
	className="dek-input"
	rows={1}
	placeholder="부제"
	aria-label="부제"
	value={dek}
	onChange={e => setDek(e.target.value)}
	spellCheck={false}
      />
    </div>
  )
}

function Toast({ msg }: { msg: string }) {
  if (!msg)
    return null
  return <div className="toast">{msg}</div>
}

export default function WriterApp() {
  const saved = initialDraft()
  const loaded = useRef(false)
  // Has the user typed their own title? Auto-fill (from the picked subject)
  // only runs while this is false, so it never clobbers a manual headline.
  // A restored draft with a non-empty title counts as user-owned.
  const titleDirty = useRef((saved.headline ?? '').trim() !== '')

  // Edit mode: populated when ?id= is in URL or after first DB save. Seeded
  // from the restored draft so reopening /write (localStorage, no ?id=) keeps
  // the existing row's id — without it the next save re-creates the row and the
  // backend rejects the duplicate slug with 409 (BUG-9 again, on the reload
  // path rather than the draft→publish path).
  const [dbPostId, setDbPostId] = useState<string | null>(saved.dbPostId ?? null)
  const dbStatusRef = useRef<string | null>(saved.dbStatus ?? null)
  // The links the loaded post has on the server. Sent back as they are until a
  // subject is on screen: an empty list would mean "remove them".
  const loadedLinksRef = useRef<{ album_ids: string[], artist_ids: string[] } | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)

  const [subject, setSubject] = useState<AlbumDetail | null>(saved.subject ?? null)
  // Live mirrors read by the per-album draft swap (onSubjectSelect) without
  // threading state through closures. draftRef is assigned its content below,
  // once every state it composes is declared; declared here so the swap can
  // reference it. subjectRef = the album whose slot is currently active.
  const subjectRef = useRef<AlbumDetail | null>(saved.subject ?? null)
  subjectRef.current = subject
  const draftRef = useRef<Omit<DraftPersist, 'lastSaved'>>(null!)
  // dirty = differs from the stored slot; unsaved = differs from the server row.
  const dirtyRef = useRef(false)
  const unsavedRef = useRef(saved.unsaved ?? false)
  const cleanKeyRef = useRef<string | null>(null)
  const [cleanSeq, setCleanSeq] = useState(0)
  /** Whatever the state updates made with this call leave on screen counts as stored. */
  const markClean = useCallback(() => {
    cleanKeyRef.current = null
    setCleanSeq(n => n + 1)
  }, [])
  const flashRef = useRef<(msg: string) => void>(() => {})
  const [loadSeq, setLoadSeq] = useState(0)
  // A stored text the writer may want back. Held here, so nothing can overwrite it
  // before they answer.
  const [offer, setOffer] = useState<{ slot: Partial<DraftPersist>, text: string, keepTyped: boolean } | null>(null)
  const [score, setScore] = useState(saved.score ?? 0)
  const [headline, setHeadline] = useState(saved.headline ?? '')
  const [dek, setDek] = useState(saved.dek ?? '')
  const [body, setBody] = useState(saved.body ?? '')
  const [section, setSection] = useState(saved.section ?? SECTION_LABELS[0])
  // STAB-5 Step 4: selected review tags (labels). Multi-select, read-only vocab
  // (REVIEW_TAG_LABELS); empty = no tags. Backend rejects any non-seeded name —
  // so sanitize the restored draft to the known vocabulary (an older draft may
  // carry a stale `tags` key from a previous writer; see initialDraft note).
  const [tags, setTags] = useState<string[]>(
    (saved.tags ?? []).filter(t => REVIEW_TAG_LABELS.includes(t)),
  )
  // FEAT-genre-subgenres Step 2: selected sub-genre ids → post create/update
  // payload `genre_ids` → `post_genres`. Opaque uuids (the picker resolves them
  // to labels via the genre tree), so no vocab sanitize like tags — just drop
  // any non-string junk from an older draft.
  const [genreIds, setGenreIds] = useState<string[]>(
    (saved.genreIds ?? []).filter(id => typeof id === 'string' && id.length > 0),
  )
  const [publishDate, setPublishDate] = useState(saved.publishDate ?? todayISO())
  // In-flight guard (WR-1): drop a second concurrent write (double-click 발행, or
  // save→publish in the same tick) so it can't create a duplicate row / 409 on the
  // unique slug. `busy` also disables the buttons for feedback.
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const runExclusive = useCallback(async (fn: () => Promise<void>) => {
    if (busyRef.current)
      return
    busyRef.current = true
    setBusy(true)
    try {
      await fn()
    }
    finally {
      busyRef.current = false
      setBusy(false)
    }
  }, [])
  const [recommendedTrackIds, setRecommendedTrackIds] = useState<string[]>(saved.recommendedTrackIds ?? [])
  // FEAT-writer-lowfreq-redesign Step 6: editor-set BEST NEW MUSIC. Seeds
  // from saved draft on mount; reseeds from fetched album.best_new on subject
  // pick (see onSubjectSelect below, fed by the command palette); reseeds from
  // post.subject_best_new on edit-mode load below.
  const [subjectBestNew, setSubjectBestNew] = useState<boolean>(saved.subjectBestNew ?? false)

  // Picking a subject. Switching to a DIFFERENT album flushes the current
  // album's draft to its own slot, then loads the target album's slot (or a
  // blank draft) — each album's WIP stays separate instead of the previous
  // album's body/title following you onto the new one (per-album drafts).
  const onSubjectSelect = useCallback((next: AlbumDetail) => {
    // A write in flight belongs to the subject on screen: switching now would file
    // its row under the next one.
    if (busyRef.current) {
      flashRef.current('저장하는 중이에요. 끝나면 다시 골라 주세요.')
      return
    }
    const prev = subjectRef.current
    const slot = loadDraftSlot(next.id)
    const draft = draftRef.current
    const typed = [draft.dek, draft.body, titleDirty.current ? draft.headline : ''].some(t => t.trim() !== '')
    const stored = [slot.headline, slot.dek, slot.body].some(t => (t ?? '').trim() !== '')
    // First pick while this work already has a draft of its own: filing the screen
    // under it would overwrite that draft. Load it, or offer it if there is text here.
    const hasStored = !prev && stored && !draft.dbPostId
    setOffer(hasStored && typed ? { slot, text: '이 작품에 쓰던 글이 있어요.', keepTyped: true } : null)
    if ((prev && prev.id !== next.id) || (hasStored && !typed)) {
      // 1. stash what's on screen now under the album we're leaving
      if (prev)
        saveDraftSlot(prev.id, { ...draft, unsaved: unsavedRef.current, lastSaved: nowTime() })
      // 2. load the album we're switching to (empty object ⇒ a fresh draft)
      markClean()
      unsavedRef.current = slot.unsaved ?? false
      loadedLinksRef.current = null
      dbStatusRef.current = slot.dbStatus ?? null
      titleDirty.current = (slot.headline ?? '').trim() !== ''
      setHeadline(slot.headline ?? (next.title ?? ''))
      setDek(slot.dek ?? '')
      setBody(slot.body ?? '')
      setScore(slot.score ?? 0)
      setSection(slot.section ?? SECTION_LABELS[0])
      setTags((slot.tags ?? []).filter(t => REVIEW_TAG_LABELS.includes(t)))
      setGenreIds((slot.genreIds ?? []).filter(id => typeof id === 'string' && id.length > 0))
      setRecommendedTrackIds(slot.recommendedTrackIds ?? [])
      setPublishDate(slot.publishDate ?? todayISO())
      setDbPostId(slot.dbPostId ?? null)
      setSubjectBestNew(slot.subjectBestNew ?? (next.kind !== 'artist' ? (next.best_new ?? false) : false))
      setSubject(next)
      return
    }
    // First pick (or re-pick of the same album): keep what's typed.
    setSubject(next)
    if (prev)
      return
    // Step 6: seed the BEST NEW toggle from the newly-picked album's flag.
    // For artist subjects (kind='artist') there's no album-level flag — leave
    // the toggle off; SubjectHero hides the badge anyway.
    if (next.kind !== 'artist')
      setSubjectBestNew(next.best_new ?? false)
    else
      setSubjectBestNew(false)
    // Auto-fill the headline from the subject name (album title or, for artist
    // subjects, the artist name stored in `title`) — but only while the user
    // hasn't typed their own. Doesn't mark the title dirty, so switching the
    // subject keeps re-filling until the writer edits it.
    if (!titleDirty.current && next.title)
      setHeadline(next.title)
  }, [])

  // Wrap setHeadline so any manual edit marks the title user-owned. Clearing it
  // back to empty re-arms auto-fill for the next subject pick.
  const onHeadlineChange = useCallback((v: string) => {
    titleDirty.current = v.trim() !== ''
    setHeadline(v)
  }, [])

  const [view, setView] = useState<WriterView>('edit')
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  // FEAT-editor-buckit Stage 2 Step 6: the '임시 저장함' inbox. `drafts` is the
  // single source of truth for both the chrome's "drafts waiting" count chip and
  // the inbox list (null = still loading). Fetched once on mount for the morning
  // arrival signal; re-fetched when the inbox opens so it reflects drafts saved
  // this session. listDrafts() returns [] on failure, so it never throws here.
  const [draftsOpen, setDraftsOpen] = useState(false)
  const [drafts, setDrafts] = useState<PostListItem[] | null>(null)
  const reloadDrafts = useCallback(() => {
    void listDrafts().then(setDrafts)
  }, [])
  useEffect(() => {
    reloadDrafts()
  }, [reloadDrafts])
  const openDrafts = useCallback(() => {
    setDraftsOpen(true)
    reloadDrafts()
  }, [reloadDrafts])
  // FEAT-album-research-notes — wide viewports show the editor|doc split view
  // (design option D); narrow ones (≤1120px CSS) fall back to this toggleable
  // drawer instead.
  const [researchDrawer, setResearchDrawer] = useState(false)
  const researchDrawerRef = useRef<HTMLElement>(null)
  useDismissable(researchDrawer, () => setResearchDrawer(false), researchDrawerRef, { lockScroll: true })

  // Split-view pane ratio (left pane %, clamped, persisted) + divider drag.
  const isWide = useIsWide()
  const [splitPct, setSplitPct] = useState(() => {
    try {
      const v = Number.parseFloat(localStorage.getItem(SPLIT_KEY) ?? '')
      // Default 52 (editor 52% / research doc 48%) gives the dense research note
      // a wider reading column; a persisted drag still wins.
      return Number.isFinite(v) ? Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, v)) : 52
    }
    catch {
      return 52
    }
  })
  const [splitDrag, setSplitDrag] = useState(false)
  const splitRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!splitDrag)
      return
    const move = (e: PointerEvent) => {
      const el = splitRef.current
      if (!el)
        return
      const r = el.getBoundingClientRect()
      setSplitPct(Math.max(SPLIT_MIN, Math.min(SPLIT_MAX, ((e.clientX - r.left) / r.width) * 100)))
    }
    const up = () => setSplitDrag(false)
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
  }, [splitDrag])
  useEffect(() => {
    if (splitDrag)
      return
    try {
      localStorage.setItem(SPLIT_KEY, String(splitPct))
    }
    catch { /* quota */ }
  }, [splitDrag, splitPct])
  // Dot starts green only if a real draft was restored (lastSaved present);
  // otherwise hollow "unsaved" — never claim a save that didn't happen.
  const [status, setStatus] = useState<SaveStatus>(saved.lastSaved ? 'saved' : 'dirty')
  const [lastSaved, setLastSaved] = useState(saved.lastSaved ?? '—')
  // Bumped on each manual 임시저장 so the chrome can replay its one-shot sync pulse.
  const [pulseKey, setPulseKey] = useState(0)
  const [toast, setToast] = useState('')

  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // dirtyRef: unsaved edits since the last localStorage write. draftRef: the
  // latest content, refreshed every render, so the 30s autosave + tab-hide flush
  // read it without re-arming their timers on every keystroke.
  draftRef.current = {
    subject,
    score,
    headline,
    dek,
    body,
    section,
    publishDate,
    recommendedTrackIds,
    tags,
    genreIds,
    subjectBestNew,
    dbStatus: dbStatusRef.current,
    // Persist the DB id so a save→reload→continue cycle updates the row instead
    // of re-creating it. The 30s flush + tab-hide flush both read draftRef, so
    // they carry the id once a save has set it.
    dbPostId,
  }

  // STAB-5 Step 4: toggle a review tag. Functional updater so rapid successive
  // toggles (before a re-render) compose instead of clobbering a stale closure.
  const onToggleTag = useCallback((label: string) => {
    setTags(prev => prev.includes(label) ? prev.filter(t => t !== label) : [...prev, label])
  }, [])

  // FEAT-genre-subgenres Step 2: toggle a sub-genre id. Functional updater (same
  // reason as onToggleTag) so rapid picks compose instead of clobbering.
  const onToggleGenre = useCallback((id: string) => {
    setGenreIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id])
  }, [])

  const flash = useCallback((msg: string) => {
    setToast(msg)
    if (toastTimer.current)
      clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(''), 2600)
  }, [])
  flashRef.current = flash

  // ⌘K / Ctrl+K opens the search palette from anywhere in the writer.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPaletteOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // FEAT-review-bucket-board Step 5: prefill the album subject from ?album=<id>
  // when arriving from the queue's "전체 편집기로 열기". Only the album is seeded;
  // the writer's own `lowfreq-draft` body/score are left untouched.
  const prefillAlbum = useCallback(async (albumId: string) => {
    const detail = await fetchAlbumDetail(albumId)
    if (detail)
      onSubjectSelect(detail)
  }, [onSubjectSelect])

  // Restore the subject for an existing DB post (?id= edit mode) from its
  // album/artist linkage. Direct setSubject — NOT onSubjectSelect, whose
  // pick semantics (per-album draft slot swap, headline auto-fill, BEST NEW
  // reseed) must not fire for a load. Guarded so a subject the user picked
  // while the fetch was in flight is never clobbered. Without this restore,
  // opening a draft from the bucket board / /drafts showed no album at all
  // (the per-album draft change stopped seeding ?id= mode from localStorage,
  // and the post load only set title/body — the subject was dropped).
  const restoreSubject = useCallback(async (albumIds: string[], artistIds: string[]) => {
    if (albumIds.length > 0) {
      const detail = await fetchAlbumDetail(albumIds[0])
      if (detail && !subjectRef.current) {
        if (!dirtyRef.current)
          markClean()
        setSubject(detail)
      }
      return
    }
    if (artistIds.length > 0) {
      const r = await fetchArtistHero(artistIds[0])
      if (r.ok && r.hero.id && !subjectRef.current) {
        if (!dirtyRef.current)
          markClean()
        setSubject({
          id: r.hero.id,
          title: r.hero.name,
          cover_url: r.hero.photo_url ?? null,
          release_date: null,
          artists: [{ id: r.hero.id, name: r.hero.name }],
          tracks: [],
          kind: 'artist',
        })
      }
    }
  }, [])

  // Put a stored slot on screen as it is, for the subject it was stored under.
  const applySlot = useCallback((slot: Partial<DraftPersist>) => {
    markClean()
    unsavedRef.current = slot.unsaved ?? false
    titleDirty.current = (slot.headline ?? '').trim() !== ''
    if (slot.subject)
      setSubject(slot.subject)
    setHeadline(slot.headline ?? '')
    setDek(slot.dek ?? '')
    setBody(slot.body ?? '')
    setScore(slot.score ?? 0)
    setSection(slot.section ?? SECTION_LABELS[0])
    setTags((slot.tags ?? []).filter(t => REVIEW_TAG_LABELS.includes(t)))
    setGenreIds(slot.genreIds ?? [])
    setRecommendedTrackIds(slot.recommendedTrackIds ?? [])
    setPublishDate(slot.publishDate ?? todayISO())
    setSubjectBestNew(slot.subjectBestNew ?? false)
    if (slot.dbPostId)
      setDbPostId(slot.dbPostId)
    if (slot.dbStatus)
      dbStatusRef.current = slot.dbStatus
    if (slot.lastSaved)
      setLastSaved(slot.lastSaved)
    setStatus('saved')
  }, [markClean])

  // Load draft from DB when ?id= is present; otherwise prefill from ?album=.
  useEffect(() => {
    loaded.current = true
    const params = new URLSearchParams(window.location.search)
    const id = params.get('id')
    if (!id) {
      const albumParam = params.get('album')
      if (albumParam)
        void prefillAlbum(albumParam)
      return
    }
    fetchPostById(id).then((post) => {
      if (!post) {
        setLoadFailed(true)
        return
      }
      setLoadFailed(false)
      setDbPostId(post.id)
      dbStatusRef.current = post.status
      loadedLinksRef.current = { album_ids: post.album_ids ?? [], artist_ids: post.artist_ids ?? [] }
      // A reload or an expired session leaves text here that the server never got.
      const slot = findUnsavedSlot(post.id)
      if (slot && ((slot.headline ?? '') !== post.title || (slot.dek ?? '') !== (post.description ?? '') || (slot.body ?? '') !== (post.body_mdx ?? '')))
        setOffer({ slot, text: '저장하지 않은 글이 이 브라우저에 있어요.', keepTyped: false })
      markClean()
      unsavedRef.current = false
      // Loading an existing post → its title is user-owned; don't let a later
      // subject pick overwrite it.
      titleDirty.current = (post.title ?? '').trim() !== ''
      setHeadline(post.title)
      setDek(post.description ?? '')
      setBody(post.body_mdx ?? '')
      setPublishDate(post.posted_date)
      setScore(post.rating ?? 0)
      if (post.category)
        setSection(post.category)
      // STAB-5 Step 4: seed the tag picker from the post's attached tags.
      setTags(post.tags ?? [])
      // FEAT-genre-subgenres Step 2: seed the sub-genre picker from post_genres.
      setGenreIds(post.genre_ids ?? [])
      const loadedIds = post.recommended_track_ids ?? []
      if (loadedIds.length > 0)
        setRecommendedTrackIds(loadedIds)
      // Step 6: seed the BEST NEW toggle from the DB-joined value the backend
      // returns. Null when the post has no single album subject.
      if (typeof post.subject_best_new === 'boolean')
        setSubjectBestNew(post.subject_best_new)
      // Restore the album/artist subject from the post's M:N linkage — edit
      // mode starts from a blank draft (per-album slots), so without this the
      // subject hero would stay empty for an existing post.
      void restoreSubject(post.album_ids ?? [], post.artist_ids ?? [])
    })
  }, [prefillAlbum, restoreSubject, applySlot, markClean, loadSeq])

  // Persist the current draft to localStorage. Called by the 30s timer, on tab
  // hide, and after a manual 임시저장. No-ops when nothing changed since the last
  // write, so the dot only flips to green when there is real work saved.
  const flushLocal = useCallback(() => {
    if (!dirtyRef.current)
      return
    const ts = nowTime()
    saveDraftSlot(subjectRef.current?.id ?? null, { ...draftRef.current, unsaved: unsavedRef.current, lastSaved: ts })
    cleanKeyRef.current = contentKey(draftRef.current)
    dirtyRef.current = false
    setLastSaved(ts)
    setStatus('saved')
  }, [])

  // Mark the draft dirty on any content change. The actual write runs on a calm
  // 30s cadence (below), not per keystroke — so the dot shows the hollow
  // "unsaved" state while typing and never churns a timestamp.
  useEffect(() => {
    if (!loaded.current)
      return
    const key = contentKey(draftRef.current)
    // The state a load or a reset leaves behind is not something the writer typed.
    // Flushing it wrote blank drafts over stored ones.
    cleanKeyRef.current ??= key
    dirtyRef.current = key !== cleanKeyRef.current
    if (dirtyRef.current) {
      unsavedRef.current = true
      setStatus('dirty')
    }
  }, [subject, score, headline, dek, body, section, publishDate, recommendedTrackIds, tags, genreIds, subjectBestNew, cleanSeq])

  // Another tab saved the same draft. With nothing typed here, take its text:
  // this tab's older copy would otherwise replace it on the next keystroke.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      const id = subjectRef.current?.id ?? null
      if (!e.newValue || !isSlotKey(e.key, id))
        return
      if (dirtyRef.current)
        flashRef.current('다른 탭에서도 이 글을 고쳤어요. 한 탭에서만 써 주세요.')
      else applySlot(loadDraftSlot(id))
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [applySlot])

  // Periodic autosave + safety flush when the tab is hidden/closed. Mounted once
  // (flushLocal is stable) so the 30s interval never resets mid-typing.
  //
  // `astro:before-preparation` is not decoration — it is the whole reason the
  // draft still survives leaving /write (FEAT-member-player Step 5b). Until that
  // step, /write had no ClientRouter, so every way out of the editor was a
  // document unload and `pagehide` caught it. Client-side routing does NOT fire
  // `pagehide`: the island just unmounts and the in-memory draft goes with it.
  // Firing the same flush before the router prepares a navigation restores the
  // guarantee exactly — no confirm dialog needed, because nothing is lost.
  useEffect(() => {
    const iv = setInterval(flushLocal, 30000)
    const onHide = () => {
      if (document.visibilityState === 'hidden')
        flushLocal()
    }
    document.addEventListener('visibilitychange', onHide)
    window.addEventListener('pagehide', flushLocal)
    document.addEventListener('astro:before-preparation', flushLocal)
    return () => {
      clearInterval(iv)
      document.removeEventListener('visibilitychange', onHide)
      window.removeEventListener('pagehide', flushLocal)
      document.removeEventListener('astro:before-preparation', flushLocal)
    }
  }, [flushLocal])

  // Resolve which server row to write. Prefer the known id; otherwise re-link to
  // an existing OWN draft with the same title. Drafts saved before dbPostId was
  // persisted lose their id across a reload — without re-linking, the next
  // save/publish POSTs a duplicate that 409s on the unique slug (the bug). The
  // backend keeps one draft per slug/title, so a title match is unambiguous;
  // adopting it lets us UPDATE in place. null → no match → a genuinely new post.
  const resolveDbId = useCallback(async (): Promise<string | null> => {
    if (dbPostId)
      return dbPostId
    const title = headline.trim()
    if (!title)
      return null
    const mine = (await listDrafts()).find(d => d.title.trim() === title)
    if (!mine)
      return null
    // Self-titled albums share a title: adopt the row only when it is about this work.
    const post = await fetchPostById(mine.id)
    if (!post)
      return null
    const linked = post.album_ids.length > 0 ? post.album_ids : post.artist_ids
    return linked.length === 0 || (subject && linked.includes(subject.id)) ? mine.id : null
  }, [dbPostId, headline, subject])

  // What the post is linked to, sent by 임시저장 and by both publish writes.
  // FEAT-writer-lowfreq-redesign Step 4: when the subject is an artist
  // (drill-in "이 아티스트를 리뷰 →"), send album_ids=[] + artist_ids=[id].
  const postLinks = () => {
    const isArtistSubject = subject?.kind === 'artist'
    if (!subject && dbPostId && loadedLinksRef.current)
      return { category: section || null, ...loadedLinksRef.current }
    return {
      category: section || null,
      album_ids: subject && !isArtistSubject ? [subject.id] : [],
      artist_ids: isArtistSubject ?
        [subject.id] :
        (subject?.artists.map(a => a.id).filter(Boolean) ?? []),
    }
  }

  const onSaveDraft = async () => {
    if (loadFailed) {
      flash('글을 불러오지 못해서 저장할 수 없어요.')
      return
    }
    if (!headline.trim()) {
      flash('제목을 입력해 주세요.')
      return
    }
    const sent = draftRef.current
    // A published post stays published. Its public page changes on 발행 only.
    const published = Boolean(dbPostId) && dbStatusRef.current === 'published'
    const isArtistSubject = subject?.kind === 'artist'
    const payload = {
      title: headline,
      description: dek,
      body_mdx: body || null,
      posted_date: publishDate,
      status: 'draft' as const,
      ...postLinks(),
      tags,
      genre_ids: genreIds,
      rating: score > 0 ? score : null,
      recommended_track_ids: recommendedTrackIds,
      // FEAT-writer-lowfreq-redesign Step 6: send only when there's an album
      // subject — for artist-only subjects or no subject, the field has no
      // meaning and the backend would no-op anyway.
      subject_best_new: subject && !isArtistSubject ? subjectBestNew : null,
    }
    const createBody = { ...payload, album_cover_url: subject?.cover_url ?? null }
    const targetId = await resolveDbId()
    let created = !targetId
    const { status: _draft, ...withoutStatus } = payload
    let res = targetId ?
      await updatePost(targetId, published ? withoutStatus : payload) :
      await savePost(createBody)
    // Stale id — the draft was hard-deleted elsewhere (e.g. /drafts) while its
    // body lived on in localStorage. Drop the dead id and create a fresh row so
    // the restored draft still saves instead of dead-ending on 404.
    if (targetId && res.status === 404) {
      setDbPostId(null)
      created = true
      res = await savePost(createBody)
    }
    if (!res.ok) {
      if (res.status === 409) {
        flash(await readErrorDetail(res, '같은 제목의 글이 있어요. 제목을 바꿔 주세요.'))
      }
      else {
        flash(`저장하지 못했어요 (${res.status}). 다시 시도해 주세요.`)
      }
      return
    }
    // Capture the row id so the mirror below persists it. On the create path
    // draftRef.current still holds the pre-save id (null) this tick — setDbPostId
    // hasn't re-rendered yet — so write the fresh id explicitly. Without it a
    // save→reload before the next render loses the DB linkage and re-creates the
    // row (409, BUG-9).
    let savedId = targetId
    if (created) {
      const json = await res.json()
      savedId = json?.id ?? null
    }
    // Sync state when we created a row OR adopted an orphan by title, so the rest
    // of the session reuses the id instead of re-looking it up.
    if (savedId && savedId !== dbPostId)
      setDbPostId(savedId)
    // Mirror the server save into localStorage and confirm it on the dot: solid
    // green + a one-shot sync pulse. dirtyRef clears so the 30s timer won't
    // redundantly re-write the same content.
    const ts = nowTime()
    dbStatusRef.current = published && !created ? 'published' : 'draft'
    // What was typed while the save was on its way has not reached the server.
    cleanKeyRef.current = contentKey(sent)
    dirtyRef.current = contentKey(draftRef.current) !== cleanKeyRef.current
    unsavedRef.current = dirtyRef.current
    saveDraftSlot(subjectRef.current?.id ?? null, { ...draftRef.current, dbPostId: savedId, dbStatus: dbStatusRef.current, unsaved: dirtyRef.current, lastSaved: ts })
    setLastSaved(ts)
    setStatus(dirtyRef.current ? 'dirty' : 'saved')
    setPulseKey(k => k + 1)
    flash(published && !created ? '저장했어요. 사이트에는 발행을 눌러야 보여요.' : '저장했어요.')
  }

  const onReset = () => {
    removeDraftSlot(subjectRef.current?.id ?? null)
    titleDirty.current = false
    // Drop the DB linkage too — a reset starts a brand-new post, so the next
    // save must create a row, not overwrite the previously-saved draft.
    setDbPostId(null)
    dbStatusRef.current = null
    loadedLinksRef.current = null
    unsavedRef.current = false
    markClean()
    setOffer(null)
    setSubject(null)
    setScore(0)
    setHeadline('')
    setDek('')
    setBody('')
    setRecommendedTrackIds([])
    setTags([])
    setGenreIds([])
    setSettingsOpen(false)
    flash('쓰던 글을 지웠어요. 임시저장한 초안은 남아 있어요.')
  }

  const onPublish = async () => {
    if (!subject || !headline.trim() || body.trim().length === 0) {
      flash('작품, 제목, 본문을 모두 채워 주세요.')
      return
    }
    const isArtistSubject = subject.kind === 'artist'
    const links = postLinks()
    // If a draft was saved first (dbPostId set), upgrade that row to
    // status="published" instead of creating a new one — otherwise the second
    // row collides on the unique slug and the backend returns 409 (BUG-9).
    const createBody = {
      title: headline,
      description: dek,
      body_mdx: body,
      posted_date: publishDate,
      status: 'published' as const,
      ...links,
      rating: score,
      tags,
      genre_ids: genreIds,
      album_cover_url: subject.cover_url,
      recommended_track_ids: recommendedTrackIds,
      subject_best_new: !isArtistSubject ? subjectBestNew : null,
    }
    const targetId = await resolveDbId()
    let res = targetId ?
      await updatePost(targetId, {
        title: headline,
        description: dek,
        body_mdx: body,
        posted_date: publishDate,
        status: 'published',
        ...links,
        rating: score,
        tags,
        genre_ids: genreIds,
        recommended_track_ids: recommendedTrackIds,
        // Step 6: same single-album-subject rule as draft path.
        subject_best_new: !isArtistSubject ? subjectBestNew : null,
      }) :
      await savePost(createBody)
    // Stale id (draft hard-deleted elsewhere) → 404 on update. Fall back to
    // creating the published row so publish doesn't dead-end. Same self-heal as
    // the draft path.
    if (targetId && res.status === 404) {
      setDbPostId(null)
      res = await savePost(createBody)
    }
    if (!res.ok) {
      if (res.status === 409) {
        flash(await readErrorDetail(res, '같은 제목의 글이 있어요. 제목을 바꿔 주세요.'))
      }
      else {
        flash(`발행하지 못했어요 (${res.status}). 다시 시도해 주세요.`)
      }
      return
    }

    const json = await res.json()
    const slug: string = json.slug ?? json.id ?? ''
    const postId: string = json.id ?? targetId ?? ''

    const gitRes = await publishToGit({
      title: headline,
      body_mdx: body,
      slug,
      categoryName: section,
      description: dek,
      posted_date: publishDate,
      album_ids: links.album_ids,
      artist_ids: links.artist_ids,
      post_id: postId,
      album_cover_url: subject.cover_url,
      rating: score,
      recommended_track_ids: recommendedTrackIds,
      tags,
    })
    if (!gitRes.ok) {
      flash('저장했지만 사이트에 올리지 못했어요. 내 글의 발행됨에서 다시 발행해 주세요.')
      return
    }

    // Astro rebuilds the static site on the new GitHub commit (~3–5 min), so
    // /review/{slug} 404s during that window. Redirect to the /reviews list page
    // instead — it works immediately and the new post appears once the build
    // completes. Reset state so the form is empty if the user navigates back.
    removeDraftSlot(subjectRef.current?.id ?? null)
    titleDirty.current = false
    // Clear the DB id so a follow-up post (without a reload) creates a fresh row
    // instead of re-updating the one just published.
    setDbPostId(null)
    dbStatusRef.current = null
    loadedLinksRef.current = null
    unsavedRef.current = false
    markClean()
    setOffer(null)
    setSubject(null)
    setScore(0)
    setHeadline('')
    setDek('')
    setBody('')
    setRecommendedTrackIds([])
    setTags([])
    setGenreIds([])
    flash('발행했어요. 3~5분 뒤 사이트에 보여요.')
    setSettingsOpen(false)
    setTimeout(() => {
      window.location.href = '/reviews/'
    }, 1800)
  }

  const s = { subject, score, headline, dek, body, publishDate, subjectBestNew }

  // Research is per-album: only an album subject (kind 'album' or legacy
  // undefined) has a note; artist subjects / no subject ⇒ no research pane.
  // The writer carries a single subject, so there is one album to research at
  // a time (the RFC's multi-album tab case can't arise in this editor).
  const researchAlbumId = subject && subject.kind !== 'artist' ? subject.id : null
  const splitActive = !!researchAlbumId && isWide && view === 'edit'

  // Quote a research-note block into the draft body as a blockquote (design's
  // ❝ 인용 affordance). Functional update — body may have changed since render.
  const onQuoteToBody = useCallback((text: string) => {
    setBody(b => `${b ? `${b.replace(/\s+$/, '')}\n\n` : ''}> ${text}\n\n`)
    flash('본문에 인용했어요.')
  }, [flash])

  const takeOffer = () => {
    if (!offer)
      return
    // What is on screen was typed before the work was picked: keep it as the
    // draft that belongs to no work.
    if (offer.keepTyped)
      saveDraftSlot(null, { ...draftRef.current, subject: null, unsaved: true, lastSaved: nowTime() })
    applySlot(offer.slot)
    setOffer(null)
  }

  const editorColumn = (
    <main className="wr-doc">
      {loadFailed && (
        <p className="wr-notice" role="alert">
          글을 불러오지 못했어요.
          <button type="button" onClick={() => setLoadSeq(n => n + 1)}>다시 시도</button>
        </p>
      )}
      {offer && (
        <p className="wr-notice" role="status">
          {offer.text}
          <button type="button" onClick={takeOffer}>불러오기</button>
          <button type="button" onClick={() => setOffer(null)}>그대로 두기</button>
        </p>
      )}
      <TitleArea headline={headline} setHeadline={onHeadlineChange} dek={dek} setDek={setDek} dim={!subject} />
      <BodyArea body={body} setBody={setBody} dim={!subject} />
    </main>
  )
  const heroBlock = (
    <>
      <SubjectHero
	subject={subject}
	score={score}
	onScoreChange={setScore}
	subjectBestNew={subjectBestNew}
	onSubjectBestNewChange={setSubjectBestNew}
	onOpenSearch={() => setPaletteOpen(true)}
      />
      <RecommendedTracksBlock
	subject={subject}
	value={recommendedTrackIds}
	onChange={setRecommendedTrackIds}
      />
    </>
  )

  return (
    <div className={`page${splitActive ? ' wr-is-split' : ''}`}>
      <WriterChrome
	view={view}
	onViewChange={setView}
	status={status}
	lastSaved={lastSaved}
	pulseKey={pulseKey}
	onOpenSearch={() => setPaletteOpen(true)}
	onOpenDrafts={openDrafts}
	draftCount={drafts?.length ?? null}
	onSave={() => runExclusive(onSaveDraft)}
	onPublish={() => setSettingsOpen(true)}
	busy={busy}
      />

      {view === 'edit' ?
        (splitActive && researchAlbumId ?
          (
            // editor | research-doc split (design option D): both panes scroll
            // independently; the divider drags the ratio (clamped + persisted).
            <div className={`wr-split${splitDrag ? ' is-dragging' : ''}`} ref={splitRef} style={{ '--wr-split-l': `${splitPct}%` } as CSSProperties}>
              <div className="wr-split-pane">
                {heroBlock}
                {editorColumn}
              </div>
              <div
	className={`wr-split-divider${splitDrag ? ' on' : ''}`}
	role="separator"
	aria-orientation="vertical"
	aria-label="패널 크기 조절"
	onPointerDown={(e) => {
                  e.preventDefault()
                  setSplitDrag(true)
                }}
              />
              <div className="wr-split-pane is-doc" aria-label="조사 노트">
                <ResearchDoc albumId={researchAlbumId} subject={subject} onQuote={onQuoteToBody} />
              </div>
            </div>
          ) :
          (
            <>
              {heroBlock}
              <div className="wr-stage">
                {editorColumn}
              </div>
            </>
          )) :
        (
          <main className="surface preview-surface">
            <PreviewView s={s} />
          </main>
        )}

      {paletteOpen && (
        <CommandPalette
	currentSubjectId={subject?.id ?? null}
	onPick={onSubjectSelect}
	onClose={() => setPaletteOpen(false)}
        />
      )}

      {draftsOpen && (
        <DraftsInbox
	drafts={drafts}
	currentPostId={dbPostId}
	onDeleted={(id) => {
		reloadDrafts()
		// Deleting the open draft leaves the editor content intact but its DB
		// row gone — drop the linkage so the next save creates a fresh row
		// instead of PUTting a 404 (the publish path already self-heals on 404).
		if (id === dbPostId)
			setDbPostId(null)
	}}
	onClose={() => setDraftsOpen(false)}
        />
      )}

      <SettingsPanel
	open={settingsOpen}
	onClose={() => setSettingsOpen(false)}
	section={section}
	tags={tags}
	genreIds={genreIds}
	publishDate={publishDate}
	subject={subject}
	body={body}
	onSectionChange={setSection}
	onToggleTag={onToggleTag}
	onToggleGenre={onToggleGenre}
	onPublishDateChange={setPublishDate}
	onDraftSave={() => runExclusive(onSaveDraft)}
	onPublish={() => runExclusive(onPublish)}
	onReset={onReset}
	busy={busy}
      />

      {/* narrow-viewport fallback for the margin rail: a FAB (CSS-hidden on wide
          screens, where the in-flow rail shows instead) opening a right drawer.
          Portaled to <body> so the fixed FAB/drawer can't be trapped by an
          ancestor transform (see the BucketBoard trash-dock lesson). */}
      {researchAlbumId && view === 'edit' && typeof document !== 'undefined' && createPortal(
        <>
          <button
	type="button"
	className="wr-research-fab"
	onClick={() => setResearchDrawer(true)}
	aria-label="조사 노트 열기"
          >
            조사 노트
          </button>
          {researchDrawer && (
            <div className="wr-research-drawer-backdrop" onClick={() => setResearchDrawer(false)} role="presentation">
              <aside ref={researchDrawerRef} className="wr-research-drawer" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="조사 노트">
                <header className="wr-research-drawer-head">
                  <div className="wr-rail-kicker">조사 노트</div>
                  <button type="button" className="wr-research-drawer-close" onClick={() => setResearchDrawer(false)} aria-label="닫기">✕</button>
                </header>
                <ResearchNote albumId={researchAlbumId} variant="panel" />
              </aside>
            </div>
          )}
        </>,
        document.body,
      )}

      <Toast msg={toast} />
    </div>
  )
}
