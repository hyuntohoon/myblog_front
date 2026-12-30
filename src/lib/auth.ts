// src/lib/auth.ts
// 환경변수 (.env.*)
// PUBLIC_COGNITO_DOMAIN=ap-northeast-254vejkeu5.auth.ap-northeast-2.amazoncognito.com
// PUBLIC_COGNITO_CLIENT_ID=68ccmcanfbvla9qbovnb9b18bt
// PUBLIC_COGNITO_REDIRECT_URI=http://localhost:4321/admin/callback   // trailingSlash: 'never' 기준 (슬래시 없음)

import { captureAuthEpoch, invalidateAuthGeneration, isAuthEpochCurrent, syncAuthIdentity } from './authIdentity'

const COGNITO_DOMAIN = import.meta.env.PUBLIC_COGNITO_DOMAIN as string
const CLIENT_ID = import.meta.env.PUBLIC_COGNITO_CLIENT_ID as string
const REDIRECT_URI = import.meta.env.PUBLIC_COGNITO_REDIRECT_URI as string // 콜백 URL (콘솔 등록값과 100% 동일)
const SCOPES = 'openid email profile'

// ───────────────────────────── PKCE ─────────────────────────────
function b64url(bytes: Uint8Array) {
	// 32바이트만 다룸(OK). 브라우저에서 안전.
	let str = ''
	for (let i = 0; i < bytes.length; i++) str += String.fromCharCode(bytes[i])
	return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}
async function sha256(input: Uint8Array) {
	const digest = await crypto.subtle.digest('SHA-256', input as any)
	return new Uint8Array(digest)
}
async function makePkce() {
	const rand = crypto.getRandomValues(new Uint8Array(32))
	const verifier = b64url(rand)
	const challenge = b64url(await sha256(new TextEncoder().encode(verifier)))
	return { verifier, challenge }
}

// ───────────────────────── Storage Keys ─────────────────────────
const LS_ACCESS = 'access_token'
const LS_ID = 'id_token'
const LS_REFRESH = 'refresh_token'
const SS_VERIFIER = 'pkce_verifier'
const SS_STATE = 'oauth_state'
const SS_RETURN_TO = 'auth_return_to'

// ─────────────────────────── Helpers ────────────────────────────

/**
 * Local-dev bypass. Backend and music services both bypass Cognito JWT
 * validation when `ENV=local`/`dev` (app/core/auth.py). To match that,
 * the frontend pretends the user is logged in whenever the page is
 * served from localhost — `apiFetch` will still send a Bearer header
 * (with a dummy token), and the server accepts it.
 *
 * In prod (any non-localhost host), tokens come from Cognito as normal.
 */
function isLocalEnv(): boolean {
	if (typeof location === 'undefined')
		return false
	const h = location.hostname
	return h === 'localhost' || h === '127.0.0.1' || h.endsWith('.local')
}

const LOCAL_DEV_TOKEN = 'local-dev'

export function getAccessToken(): string | null {
	if (isLocalEnv())
		return LOCAL_DEV_TOKEN
	return localStorage.getItem(LS_ACCESS)
}
export function isLoggedIn(): boolean {
	if (isLocalEnv())
		return true
	return !!localStorage.getItem(LS_ACCESS)
}
export function getAuthHeader(): Record<string, string> {
	const t = getAccessToken()
	return t ? { Authorization: `Bearer ${t}` } : {}
}

// ─────────────────────── Login / Logout ─────────────────────────
/**
 * Cognito IdP identifiers registered on the user pool (workspace #565).
 * Passing one deep-links straight to that provider's consent screen and
 * skips the hosted-UI provider picker. Omit → the hosted UI (email +
 * whatever IdPs are enabled).
 */
export type IdentityProvider = 'Google' | 'Kakao'

/**
 * 로그인 시작. 로그인 완료 후에는 로그인 직전 페이지로 돌아간다(콜백 처리에서
 * `consumeReturnTo()`로 결정; 캡처가 없으면 홈 — multi-user surface audit
 * 2026-07-14: 항상 홈으로 보내던 동작은 평가하려던 앨범 등 원래 의도를 잃었다).
 * @param force true이면 매번 로그인 폼 강제(prompt=login)
 * @param identityProvider 지정 시 해당 IdP(Google/Kakao) 동의 화면으로 바로 딥링크
 *   (`identity_provider`). 콜백은 기존 /admin/callback을 그대로 재사용한다.
 */
export async function goLogin(force: boolean = false, identityProvider?: IdentityProvider) {
	// ENV guard
	if (COGNITO_DOMAIN.includes('/')) {
		console.error(
			'[auth] PUBLIC_COGNITO_DOMAIN should not contain a path:',
			COGNITO_DOMAIN,
		)
	}

	// Capture the pre-login location (same-origin path only) so the callback can
	// return the user to what they were doing. The callback's retry goLogin runs
	// ON /admin/callback — skip capture there so the earlier value survives.
	try {
		if (!location.pathname.startsWith('/admin/callback'))
			sessionStorage.setItem(SS_RETURN_TO, location.pathname + location.search + location.hash)
	}
	catch { /* sessionStorage unavailable — login still works, lands on home */ }

	const { verifier, challenge } = await makePkce()
	sessionStorage.setItem(SS_VERIFIER, verifier)

	const state = crypto.randomUUID()
	sessionStorage.setItem(SS_STATE, state)

	const url = new URL(`https://${COGNITO_DOMAIN}/oauth2/authorize`)
	const params: Record<string, string> = {
		client_id: CLIENT_ID,
		response_type: 'code',
		scope: SCOPES,
		redirect_uri: REDIRECT_URI, // 콘솔 Callback URL과 100% 동일(슬래시 유무까지)
		code_challenge: challenge,
		code_challenge_method: 'S256',
		state,
	}
	if (force)
params.prompt = 'login'
	if (identityProvider)
params.identity_provider = identityProvider
	url.search = new URLSearchParams(params).toString()

	location.assign(url.toString())
}

/**
 * 로그인 직전에 캡처해 둔 되돌아갈 경로를 꺼내고(1회성) 검증한다. 같은
 * origin의 절대 경로(`/...`)만 허용 — `//host` 형태의 protocol-relative
 * 오픈 리다이렉트를 차단한다. 없거나 검증 실패면 홈.
 */
export function consumeReturnTo(): string {
	try {
		const v = sessionStorage.getItem(SS_RETURN_TO)
		sessionStorage.removeItem(SS_RETURN_TO)
		if (v && v.startsWith('/') && !v.startsWith('//'))
			return v
	}
	catch { /* ignore */ }
	return '/'
}

/**
 * 콜백 처리: code → 토큰 교환 및 저장. 이동은 호출부(callback.client.ts)가
 * 담당한다(캡처된 returnTo, 없으면 홈).
 */
export async function handleCallback() {
	const qs = new URLSearchParams(location.search)
	const code = qs.get('code')
	const state = qs.get('state')
	const savedState = sessionStorage.getItem(SS_STATE)
	if (!code || !state || state !== savedState) {
		throw new Error('Invalid OAuth state or missing code')
	}

	const verifier = sessionStorage.getItem(SS_VERIFIER)
	if (!verifier) {
		throw new Error('Missing PKCE verifier')
	}

	const body = new URLSearchParams({
		grant_type: 'authorization_code',
		client_id: CLIENT_ID,
		code,
		redirect_uri: REDIRECT_URI, // 로그인 시작 때와 동일해야 함
		code_verifier: verifier,
	})

	// FIX-auth-identity-lifecycle Step 1: the exchange is a network round trip, and
	// another tab can log out while it is in flight. Capture the boundary before it.
	const epoch = captureAuthEpoch()

	const tokenEndpoint = `https://${COGNITO_DOMAIN}/oauth2/token`
	const resp = await fetch(tokenEndpoint, {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		body,
	})
	if (!resp.ok) {
		// 디버깅을 위해 본문 노출
		throw new Error(
			`Token exchange failed: ${resp.status} ${await resp.text()}`,
		)
	}
	const json = await resp.json()

	// The PKCE material is single-use and must go regardless of whether we commit —
	// leaving it behind would let a later callback replay this exchange's state.
	sessionStorage.removeItem(SS_VERIFIER)
	sessionStorage.removeItem(SS_STATE)

	if (!isAuthEpochCurrent(epoch)) {
		// Signed out (or signed in as someone else) while the exchange was in flight.
		// Committing here would silently resurrect a session the user already ended.
		// Surfaced verbatim by `callback.client.ts`, which shows it next to a retry
		// button — so it is written for the person reading it, not for a log.
		throw new Error('다른 탭에서 로그아웃됐어요. 다시 로그인해 주세요.')
	}

	localStorage.setItem(LS_ACCESS, json.access_token || '')
	if (json.id_token)
localStorage.setItem(LS_ID, json.id_token)
	if (json.refresh_token)
localStorage.setItem(LS_REFRESH, json.refresh_token)

	// Publish the new identity to this tab (other tabs get the `storage` event).
	syncAuthIdentity()
}

/**
 * Cognito access tokens have a 60-min TTL. Refresh tokens last 90 days from the
 * first sign-in — Cognito never extends that window (infra/cognito.tf).
 * Call this when an authed request returns 401: it exchanges the stored
 * refresh_token for a new access_token. Returns the new token on success,
 * null on failure (caller should goLogin() in that case).
 *
 * A page can mount many widgets that each call `apiFetch` independently
 * (buckets, reviews, member profile, lyrics, …). When the access token
 * expires, they all 401 at once — without sharing one in-flight attempt,
 * each fires its own POST to Cognito's token endpoint, and the first one
 * to fail for any reason (throttling, a transient network blip) forces a
 * full re-login even though a sibling call's refresh may have succeeded a
 * moment later. Mirrors the `inflightMint` pattern in spotifyPlayback.ts.
 */
let inflightRefresh: Promise<string | null> | null = null

/**
 * `signal` is the CALLER's deadline, not the refresh's. When it fires this call
 * rejects with the abort reason and stops waiting, but the shared refresh keeps
 * running for every other waiter — one widget's 15-second ceiling must not cancel a
 * refresh three siblings are still depending on.
 *
 * Rejecting rather than returning null is deliberate: `apiFetch` must be able to tell
 * "the deadline passed" from "Cognito said no", because only the second one may send
 * the user to the login page (FIX-auth-identity-lifecycle invariant 3).
 *
 * @throws the abort reason when `signal` aborts before the refresh settles.
 */
export async function refreshAccessToken(signal?: AbortSignal): Promise<string | null> {
	if (!inflightRefresh) {
		const shared = refreshAccessTokenOnce()
		inflightRefresh = shared
		// Cleared on the shared promise itself, not in a caller's `finally`: an
		// aborted caller stops awaiting, and clearing there would leave the next
		// caller to start a second refresh while this one is still open.
		// `.catch` before `.finally` so a rejection is observed here rather than
		// surfacing as an unhandled rejection: `refreshAccessTokenOnce` returns null
		// for every network failure, but its first `localStorage.getItem` sits outside
		// that try and does throw in a browser with storage disabled. Callers still
		// see the rejection through `pending` below.
		void shared.catch(() => null).finally(() => {
			if (inflightRefresh === shared)
				inflightRefresh = null
		})
	}
	const pending = inflightRefresh
	if (!signal)
		return pending
	if (signal.aborted)
		throw signal.reason ?? new DOMException('Aborted', 'AbortError')

	let onAbort!: () => void
	try {
		return await new Promise<string | null>((resolve, reject) => {
			onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
			signal.addEventListener('abort', onAbort, { once: true })
			pending.then(resolve, reject)
		})
	}
	finally {
		signal.removeEventListener('abort', onAbort)
	}
}

async function refreshAccessTokenOnce(): Promise<string | null> {
	const refresh = localStorage.getItem(LS_REFRESH)
	if (!refresh)
		return null

	// Captured BEFORE the request so the commit below can prove nothing moved while
	// it was in flight — including a logout in another tab, which reaches this one
	// only as an asynchronously-delivered `storage` event.
	const epoch = captureAuthEpoch()

	const body = new URLSearchParams({
		grant_type: 'refresh_token',
		client_id: CLIENT_ID,
		refresh_token: refresh,
	})

	try {
		const resp = await fetch(`https://${COGNITO_DOMAIN}/oauth2/token`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body,
		})
		if (!resp.ok) {
			// `invalid_grant` is Cognito saying this session is over (expired or
			// revoked). Any other refusal — throttling, a 5xx — says nothing about it.
			const { error } = await resp.json().catch(() => ({})) as { error?: string }
			if (resp.status === 400 && error === 'invalid_grant' && isAuthEpochCurrent(epoch))
				forgetSession()
			return null
		}
		const json = await resp.json() as { access_token?: string, id_token?: string }
		if (!json.access_token)
			return null
		if (!isAuthEpochCurrent(epoch)) {
			// Logged out, or switched accounts, while this refresh was in flight.
			// Writing the token now is how a signed-out session came back to life.
			return null
		}
		localStorage.setItem(LS_ACCESS, json.access_token)
		if (json.id_token)
			localStorage.setItem(LS_ID, json.id_token)
		// Cognito does not rotate the refresh_token by default; keep the stored one.
		// The id_token may carry a new `sub` only in the account-switch case, which
		// the epoch check above has already rejected — so identity cannot move here.
		return json.access_token
	}
	catch {
		return null
	}
}

/** Drop the stored tokens and tell this tab's subscribers; other tabs get `storage`. */
function forgetSession(): void {
	localStorage.removeItem(LS_ACCESS)
	localStorage.removeItem(LS_ID)
	localStorage.removeItem(LS_REFRESH)
	syncAuthIdentity(true)
}

export function logout() {
	// FIX-auth-identity-lifecycle Step 1 — invalidate FIRST, clear second. Anything
	// already in flight (this tab's refresh, a sibling tab's) loses its right to
	// commit at this line, before the tokens it would have overwritten are gone, and
	// before the navigation below starts tearing this document down.
	invalidateAuthGeneration()

	// Clearing storage only forgets the refresh token on THIS device; a copy lifted
	// earlier (XSS, a shared machine's backup) would keep minting access tokens for
	// the whole 90-day window. Revoke it server-side as well. `keepalive` lets the
	// request outlive the navigation below; form-encoded is a CORS-simple request, so
	// there is no preflight to lose. Fire-and-forget: a failed revoke must not keep
	// the user signed in locally.
	const refresh = localStorage.getItem(LS_REFRESH)
	if (refresh) {
		void fetch(`https://${COGNITO_DOMAIN}/oauth2/revoke`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ token: refresh, client_id: CLIENT_ID }),
			keepalive: true,
		}).catch(() => {})
	}

	localStorage.removeItem(LS_ACCESS)
	localStorage.removeItem(LS_ID)
	localStorage.removeItem(LS_REFRESH)
	// Republish now that the tokens are actually gone, so same-tab subscribers
	// (Pocket, playback) see `anon` rather than the identity they had a line ago.
	syncAuthIdentity()

	// 로그인 UI를 통한 완전 로그아웃
	const logoutUri = new URL(REDIRECT_URI).origin // 로그아웃 후 보여줄 페이지
	const u = new URL(`https://${COGNITO_DOMAIN}/logout`)
	u.search = new URLSearchParams({
		client_id: CLIENT_ID,
		logout_uri: logoutUri,
	}).toString()
	location.assign(u.toString())
}

// ─────────────────────── fetch 래퍼 ────────────────────────────
export async function authFetch(url: string, init: RequestInit = {}) {
	const headers = new Headers(init.headers || {})
	if (!headers.has('Content-Type'))
		headers.set('Content-Type', 'application/json')

	const token = getAccessToken()
	if (token)
headers.set('Authorization', `Bearer ${token}`)

	return fetch(url, { ...init, headers })
}
