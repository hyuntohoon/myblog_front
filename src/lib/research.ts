// FEAT-album-research-notes Step 5 — front client + shared store for the
// per-album AI research note. Two authed routes (Step 4 contract):
//   GET  /api/research/albums/{id}  → latest note (404 when none yet)
//   POST /api/research/albums/{id}  → first-run / restart / refine trigger
// Both go through apiFetch (Bearer + 401 refresh); the note belongs to the
// ALBUM, not the surface, so the BucketBoard cover panel and the /write rail
// share one cache keyed by album_id. A tiny external store (useSyncExternalStore)
// lets a cover badge and an opened panel for the same album stay in lock-step,
// and dedupes the GET when several surfaces mount for one album at once.
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { apiFetch } from '@lib/api'
import type { components } from '@lib/api.gen'

const BASE = import.meta.env.PUBLIC_BACKEND_API_URL as string

export type ResearchNote = components['schemas']['Backend_AlbumResearchResponse']
export type ResearchStatus = 'queued' | 'running' | 'done' | 'failed'
export interface ResearchTrigger { mode?: 'restart' | 'refine', instruction?: string }

export const RESEARCH_STATUS_LABEL: Record<ResearchStatus, string> = {
	queued: '대기 중',
	running: '조사 중',
	done: '조사 완료',
	failed: '실패',
}

// Dot color from the crate board's existing status vocabulary (green/amber/red)
// so research reads as part of the same system. Shared by the note panel and
// the per-cover badge.
export function researchStatusColor(s: ResearchStatus | null): string {
	if (s === 'done')
		return 'oklch(0.58 0.10 155)'
	if (s === 'running')
		return 'var(--color-warn)'
	if (s === 'failed')
		return 'var(--color-accent)'
	return 'var(--color-faded)' // queued / unknown
}

// ── raw API ───────────────────────────────────────────────────────────────--
/** GET the latest note for an album. 404 (never researched) maps to null. */
export async function fetchAlbumResearch(albumId: string): Promise<ResearchNote | null> {
	const res = await apiFetch(`${BASE}/api/research/albums/${encodeURIComponent(albumId)}`, { method: 'GET' })
	if (!res)
		throw new Error('network error (no response)')
	if (res.status === 404)
		return null
	if (!res.ok)
		throw new Error(`HTTP ${res.status}`)
	return res.json() as Promise<ResearchNote>
}

type StatusMapResponse = components['schemas']['Backend_ResearchStatusMapResponse']

/**
 * GET batched {album_id -> status} for many albums in ONE request — backs the
 * cover dots. Replaces the per-cover note GET fan-out (album-count concurrent
 * requests on board mount) that hit the Lambda concurrency ceiling → 503s.
 */
// Ids per status GET. Each id costs ~39 URL bytes (36 + an encoded comma), and
// CloudFront rejects URLs over 8,192 bytes — the board crossed ~210 ids once the
// Spotify library's covers joined the poll (FEAT-spotify-library-autosync), so the
// batch is split. 100 ids ≈ 3.9 KB, well inside the limit and the server's 500 cap.
export const RESEARCH_STATUS_CHUNK = 100

export async function fetchResearchStatusBatch(albumIds: string[]): Promise<Record<string, ResearchStatus>> {
	const ids = [...new Set(albumIds.filter(Boolean))]
	if (!ids.length)
		return {}
	const chunks: string[][] = []
	for (let i = 0; i < ids.length; i += RESEARCH_STATUS_CHUNK)
		chunks.push(ids.slice(i, i + RESEARCH_STATUS_CHUNK))
	const parts = await Promise.all(chunks.map(async (chunk) => {
		const res = await apiFetch(`${BASE}/api/research/status?album_ids=${encodeURIComponent(chunk.join(','))}`, { method: 'GET' })
		if (!res || !res.ok)
			throw new Error(`HTTP ${res?.status}`)
		const data = await res.json() as StatusMapResponse
		return (data.statuses ?? {}) as Record<string, ResearchStatus>
	}))
	return Object.assign({}, ...parts) as Record<string, ResearchStatus>
}

/** POST a trigger — no body = first run; {mode:'restart'} redo; {mode:'refine',instruction} augment. */
export async function postAlbumResearch(albumId: string, body: ResearchTrigger = {}): Promise<ResearchNote> {
	const res = await apiFetch(`${BASE}/api/research/albums/${encodeURIComponent(albumId)}`, {
		method: 'POST',
		body: JSON.stringify(body),
	})
	if (!res)
		throw new Error('network error (no response)')
	if (!res.ok)
		throw new Error(`HTTP ${res.status}`)
	return res.json() as Promise<ResearchNote>
}

// ── external store (album_id → entry) ───────────────────────────────────────
interface Entry {
	note: ResearchNote | null
	loading: boolean
	error: boolean
	/** A GET has resolved at least once (note may legitimately be null). */
	loaded: boolean
}
const EMPTY: Entry = { note: null, loading: false, error: false, loaded: false }
const cache = new Map<string, Entry>()
const subs = new Map<string, Set<() => void>>()
const inflight = new Map<string, Promise<void>>()

function getEntry(albumId: string): Entry {
	return cache.get(albumId) ?? EMPTY
}
function setEntry(albumId: string, patch: Partial<Entry>) {
	cache.set(albumId, { ...getEntry(albumId), ...patch })
	const s = subs.get(albumId)
	if (s) {
		for (const cb of s)
			cb()
	}
}
function subscribe(albumId: string, cb: () => void): () => void {
	let s = subs.get(albumId)
	if (!s) {
		s = new Set()
		subs.set(albumId, s)
	}
	s.add(cb)
	return () => void s.delete(cb)
}

/** Load (or refresh) the note. Dedupes concurrent loads; force=true bypasses the cache (poll). */
function load(albumId: string, force = false): Promise<void> {
	const cur = getEntry(albumId)
	if (!force && (cur.loaded || cur.loading))
		return inflight.get(albumId) ?? Promise.resolve()
	setEntry(albumId, { loading: true, error: false })
	const p = fetchAlbumResearch(albumId)
		.then(note => setEntry(albumId, { note, loading: false, error: false, loaded: true }))
		.catch(() => setEntry(albumId, { loading: false, error: true, loaded: true }))
		.finally(() => void inflight.delete(albumId))
	inflight.set(albumId, p)
	return p
}

/** POST a trigger then fold the returned row straight into the store (no extra GET). False when it failed. */
async function mutate(albumId: string, body: ResearchTrigger): Promise<boolean> {
	setEntry(albumId, { loading: true, error: false })
	try {
		const note = await postAlbumResearch(albumId, body)
		setEntry(albumId, { note, loading: false, error: false, loaded: true })
		return true
	}
	catch {
		// Keep any prior note in place (refine must never blank the panel on a
		// failed POST — see RFC); just surface the error + drop the spinner.
		setEntry(albumId, { loading: false, error: true })
		return false
	}
}

// ── hook ────────────────────────────────────────────────────────────────---
export interface UseResearch {
	note: ResearchNote | null
	status: ResearchStatus | null
	loading: boolean
	error: boolean
	loaded: boolean
	/** First-run manual trigger (no mode). */
	trigger: () => Promise<boolean>
	/** Incremental augment — keeps the existing note, sends the instruction. */
	refine: (instruction: string) => Promise<boolean>
	/** Full redo — clears the note server-side, re-queues. */
	restart: () => Promise<boolean>
	reload: () => Promise<void>
}

function noop() {}

/**
 * Subscribe a component to an album's research note. `auto` triggers a lazy GET
 * on mount (used by research-active surfaces); leave it false to load only on an
 * explicit action. Polls every 4s while the row is queued/running, then stops.
 */
export function useResearch(albumId: string | null, opts: { auto?: boolean } = {}): UseResearch {
	const { auto = false } = opts
	const sub = useCallback((cb: () => void) => (albumId ? subscribe(albumId, cb) : noop), [albumId])
	const snapshot = useCallback(() => (albumId ? getEntry(albumId) : EMPTY), [albumId])
	const entry = useSyncExternalStore(sub, snapshot, snapshot)
	const status = (entry.note?.status ?? null) as ResearchStatus | null

	useEffect(() => {
		if (auto && albumId) {
			const e = getEntry(albumId)
			if (!e.loaded && !e.loading)
				void load(albumId)
		}
	}, [auto, albumId])

	// Poll while the poller is still working the row. Safety-capped so a row
	// wedged in 'running' (laptop slept mid-run) can't poll forever.
	useEffect(() => {
		if (!albumId || (status !== 'queued' && status !== 'running'))
			return
		let n = 0
		const iv = setInterval(() => {
			if (document.hidden)
				return // pause polling while the tab is backgrounded (no DB hit)
			n += 1
			if (n > 30) { // ~10 min safety wall at 20s — a row wedged in 'running' can't poll forever
				clearInterval(iv)
				return
			}
			void load(albumId, true)
		}, 20000)
		return () => clearInterval(iv)
	}, [albumId, status])

	const trigger = useCallback(() => (albumId ? mutate(albumId, {}) : Promise.resolve(false)), [albumId])
	const refine = useCallback((instruction: string) => (albumId ? mutate(albumId, { mode: 'refine', instruction }) : Promise.resolve(false)), [albumId])
	const restart = useCallback(() => (albumId ? mutate(albumId, { mode: 'restart' }) : Promise.resolve(false)), [albumId])
	const reload = useCallback(() => (albumId ? load(albumId, true) : Promise.resolve()), [albumId])

	return { note: entry.note, status, loading: entry.loading, error: entry.error, loaded: entry.loaded, trigger, refine, restart, reload }
}

/**
 * Batched research status for a whole board's covers (one request per
 * RESEARCH_STATUS_CHUNK ids), polled only while some album is queued/running. Replaces the
 * per-cover GET that fired album-count concurrent note fetches on mount and
 * throttled the Lambda. Covers fall back to the bucket-payload seed when this
 * hasn't resolved (or the batch GET transiently fails), so it never blanks a dot.
 */
export function useResearchStatusMap(albumIds: string[]): Record<string, ResearchStatus> {
	// Stable key so the effect doesn't re-fire on array identity every render.
	const key = useMemo(() => [...new Set(albumIds.filter(Boolean))].sort().join(','), [albumIds])
	const [map, setMap] = useState<Record<string, ResearchStatus>>({})

	useEffect(() => {
		if (!key) {
			setMap({})
			return
		}
		const ids = key.split(',')
		let alive = true
		let timer: ReturnType<typeof setTimeout> | null = null
		const tick = async () => {
			if (document.hidden) { // pause board polling while backgrounded; re-check in 20s (no DB hit)
				timer = setTimeout(() => void tick(), 20000)
				return
			}
			let m: Record<string, ResearchStatus> | null = null
			try {
				m = await fetchResearchStatusBatch(ids)
			}
			catch {
				m = null // keep the last good map; covers fall back to the seed
			}
			if (!alive)
				return
			if (m)
				setMap(m)
			// Keep polling (one request) only while the poller is still working a row.
			const busy = m ? Object.values(m).some(s => s === 'queued' || s === 'running') : false
			if (busy)
				timer = setTimeout(() => void tick(), 20000)
		}
		void tick()
		return () => {
			alive = false
			if (timer)
				clearTimeout(timer)
		}
	}, [key])

	return map
}
