// FEAT-today-buckit Step 6 — typed client for the owner-curated "song of the
// day" store (backend service). The GETs are PUBLIC (edge_guard catch-all —
// plain fetch, no auth, so logged-out visitors can read the pick + history);
// PUT/DELETE are owner-only (Cognito-JWT routes at the API Gateway, gated by
// require_owner in the Lambda). Mirrors components/member/integrations.api.ts.
import { apiFetch } from '@lib/api'
import type { components } from '@lib/api.gen'

const BASE = import.meta.env.PUBLIC_BACKEND_API_URL as string

export type DailyPick = components['schemas']['Backend_DailyPickItem']
export type UpsertTodaysPick = components['schemas']['Backend_UpsertTodaysPickRequest']
export type DailyPickQueueItem = components['schemas']['Backend_DailyPickQueueItem']
export type AddToPickQueue = components['schemas']['Backend_AddToPickQueueRequest']

/**
 * Today's pick, or null on a no-pick day. Public (edge_guard).
 *
 * THROWS on transport failure / non-200 — the caller must be able to tell "the
 * owner posted nothing today" (hide the section) from "the read failed" (hold
 * the reserved space). Collapsing both into null let a transient 5xx yank the
 * section out from under the reader (FIX-home-module-cls).
 */
export async function getTodaysPick(): Promise<DailyPick | null> {
	// Plain fetch — this is a public read; apiFetch would attempt token refresh
	// + goLogin on a 401 that a logged-out visitor never triggers anyway, but
	// keeping the public read token-free is clearer and matches TodayAlbumBuckit.
	const res = await fetch(`${BASE}/api/todays-pick`)
	if (!res.ok)
		throw new Error(`todays-pick ${res.status}`)
	return (await res.json()) as DailyPick | null
}

/** Date-desc history of past picks. Public (edge_guard). Throws on any failure. */
export async function getTodaysPickHistory(limit = 50, before?: string): Promise<DailyPick[]> {
	const params = new URLSearchParams({ limit: String(limit) })
	if (before)
		params.set('before', before)
	const res = await fetch(`${BASE}/api/todays-pick/history?${params}`)
	if (!res.ok)
		throw new Error(`todays-pick history ${res.status}`)
	return (await res.json()) as DailyPick[]
}

/** PUT today's pick (upsert — re-POST overwrites the same day). Owner-only. */
export async function putTodaysPick(payload: UpsertTodaysPick): Promise<DailyPick | null> {
	const res = await apiFetch(`${BASE}/api/todays-pick`, {
		method: 'PUT',
		body: JSON.stringify(payload),
	})
	if (!res || !res.ok)
		return null
	return (await res.json()) as DailyPick
}

/** DELETE today's pick ("unpost today"). Owner-only. Returns true iff removed. */
export async function deleteTodaysPick(): Promise<boolean> {
	const res = await apiFetch(`${BASE}/api/todays-pick`, { method: 'DELETE' })
	// 204 = removed; 404 = nothing posted today. Treat 404 as "already empty".
	return !!res && (res.status === 204 || res.status === 404)
}

// ── staging queue (FEAT-todays-pick-queue Step 4) ────────────────────────────
// Owner-only INCLUDING the GET (require_owner in-Lambda, Cognito JWT at the API
// Gateway) — every call goes through apiFetch so the Bearer token is attached.

/** Staged picks, newest-first (server-ordered). null = request failed. */
export async function getPickQueue(): Promise<DailyPickQueueItem[] | null> {
	const res = await apiFetch(`${BASE}/api/todays-pick/queue`)
	if (!res || !res.ok)
		return null
	return (await res.json()) as DailyPickQueueItem[]
}

/** Stage a track. Re-adding the same track_id is a server-side no-op (returns the existing row). */
export async function addToPickQueue(payload: AddToPickQueue): Promise<DailyPickQueueItem | null> {
	const res = await apiFetch(`${BASE}/api/todays-pick/queue`, {
		method: 'POST',
		body: JSON.stringify(payload),
	})
	if (!res || !res.ok)
		return null
	return (await res.json()) as DailyPickQueueItem
}

/** Remove a staged pick. 404 = already gone — treat as removed. */
export async function removeFromPickQueue(queueId: string): Promise<boolean> {
	const res = await apiFetch(`${BASE}/api/todays-pick/queue/${encodeURIComponent(queueId)}`, { method: 'DELETE' })
	return !!res && (res.status === 204 || res.status === 404)
}

/** Post a staged pick as today's pick; the queue row is consumed atomically. */
export async function promoteFromPickQueue(queueId: string): Promise<DailyPick | null> {
	const res = await apiFetch(`${BASE}/api/todays-pick/queue/${encodeURIComponent(queueId)}/promote`, { method: 'POST' })
	if (!res || !res.ok)
		return null
	return (await res.json()) as DailyPick
}
