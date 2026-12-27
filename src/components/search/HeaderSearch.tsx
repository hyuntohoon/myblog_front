// FEAT-global-search — the header search field + instant dropdown island.
// Replaces the Pagefind ⌘K dialog as the site's single global search. Public =
// DB-only (no Spotify candidate rows). Dropdown groups 평론(reviews, from the
// build-time index) + 아티스트/앨범/곡 (unified search); artist/review rows
// navigate (hub / review page), album/track rows open the app-wide album
// overlay (ARCH-entity-interaction-unify Step 3; id-less rows stay static).
// Enter on an active row navigates or opens; otherwise → the full /search page.
import { useEffect, useRef, useState } from 'react'
import type { ReviewHit } from '@lib/reviewIndex'
import type { AlbumHit, TrackHit } from '@lib/useMusicSearch'
import { filterReviews, loadReviews } from '@lib/reviewIndex'
import { useMusicSearch } from '@lib/useMusicSearch'
import { isApplePlatform } from '@lib/platform'
import { artistHref, openAlbum, openTrackAlbum, reviewHref } from '@lib/entityLinks'
import { ResultRow } from './atoms'

const DROPDOWN_LIMIT = 4

function submitAll(q: string) {
	const v = q.trim()
	window.location.href = v ? `/search?q=${encodeURIComponent(v)}` : '/search'
}

/** The dropdown's non-result body: one lead line and an optional explanation. */
function DropNote({ lead, sub }: { lead: string, sub?: string }) {
	return (
		<div className="gs-drop-empty">
			<span className="serif italic gs-empty-lead">{lead}</span>
			{sub && <span className="mono gs-empty-sub">{sub}</span>}
		</div>
	)
}

function Group({ label, count, children }: { label: string, count: number, children: React.ReactNode }) {
	return (
		<section className="gs-group">
			<header className="gs-group-head">
				<span className="gs-group-label mono">{label}</span>
				<span className="gs-group-count mono">{count}</span>
			</header>
			<div className="gs-group-rows">{children}</div>
		</section>
	)
}

export default function HeaderSearch() {
	const s = useMusicSearch({ recallTypes: ['album', 'artist', 'track'] })
	const { setQuery: setCoreQuery, runDbSearch } = s
	const [q, setQ] = useState('')
	const [open, setOpen] = useState(false)
	// Mobile (<768px) collapses the field to an icon; tapping it opens the
	// search as a full-width fixed overlay (FEAT-mobile-web-app Step 1).
	const [mobOpen, setMobOpen] = useState(false)
	const [activeIdx, setActiveIdx] = useState(-1)
	const [reviews, setReviews] = useState<ReviewHit[]>([])
	// The text the last finished DB search was for. Until it matches the field,
	// zero rows mean "not searched yet", not "no results".
	const [searchedFor, setSearchedFor] = useState('')
	const sentRef = useRef('')
	const inputRef = useRef<HTMLInputElement>(null)
	const wrapRef = useRef<HTMLDivElement>(null)
	const debounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
	// On /search the page renders its own first-class field (M4); suppress this
	// header dropdown there so it doesn't overlay the page hero. The input still
	// works as a quick-nav (Enter → submitAll). State (not a const): this island
	// is transition:persist-ed, so the current path changes under it (Step 3).
	const [onSearchPage, setOnSearchPage] = useState(
		() => typeof window !== 'undefined' && window.location.pathname.startsWith('/search'),
	)

	// ClientRouter navigation: the persisted island crosses pages — close the
	// dropdown/overlay and re-derive the /search suppression for the new URL.
	useEffect(() => {
		const onSwap = () => {
			setOpen(false)
			setMobOpen(false)
			setOnSearchPage(window.location.pathname.startsWith('/search'))
		}
		document.addEventListener('astro:after-swap', onSwap)
		return () => document.removeEventListener('astro:after-swap', onSwap)
	}, [])

	// The hint names the key this keyboard has. Set after mount: the static HTML
	// is one file for every platform.
	const [apple, setApple] = useState(false)
	useEffect(() => setApple(isApplePlatform()), [])

	// ⌘K / Ctrl+K focuses the field (the single global owner, post-Pagefind)
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
				e.preventDefault()
				inputRef.current?.focus()
				setOpen(true)
			}
		}
		window.addEventListener('keydown', onKey)
		return () => window.removeEventListener('keydown', onKey)
	}, [])

	// close on outside click (dropdown and, on mobile, the overlay itself)
	useEffect(() => {
		if (!open && !mobOpen)
			return
		const onDown = (e: MouseEvent) => {
			if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
				setOpen(false)
				setMobOpen(false)
			}
		}
		window.addEventListener('mousedown', onDown)
		return () => window.removeEventListener('mousedown', onDown)
	}, [open, mobOpen])

	// A closed dropdown has no active row: Enter after Escape searches instead of
	// opening the row the arrows had reached.
	useEffect(() => {
		if (!open)
			setActiveIdx(-1)
	}, [open])

	// focus the field as soon as the mobile overlay opens
	useEffect(() => {
		if (mobOpen)
			inputRef.current?.focus()
	}, [mobOpen])

	// debounced search + review filter as the query changes
	useEffect(() => {
		setActiveIdx(-1)
		clearTimeout(debounceRef.current)
		const v = q.trim()
		if (!v) {
			setReviews([])
			sentRef.current = ''
			setCoreQuery('')
			return
		}
		debounceRef.current = setTimeout(() => {
			// Setting the same query again would cancel its running search without
			// starting another.
			if (sentRef.current !== v) {
				sentRef.current = v
				setCoreQuery(v)
			}
			loadReviews()
				.then(idx => setReviews(filterReviews(idx, v).slice(0, DROPDOWN_LIMIT)))
				// FIX-user-flow-state-consistency leg 3 — the index rejects on failure
				// now (and drops its memo, so the next keystroke reconnects). Keep the
				// dropdown alive on the DB facets and drop only the 평론 rows.
				.catch(() => setReviews([]))
		}, 180)
		return () => clearTimeout(debounceRef.current)
	}, [q, setCoreQuery])

	// run the DB search once the core query catches up
	useEffect(() => {
		if (!s.query.trim())
			return
		let alive = true
		void runDbSearch().then(() => {
			if (alive)
				setSearchedFor(s.query)
		})
		return () => {
			alive = false
		}
	}, [s.query, runDbSearch])

	const artists = s.artists.slice(0, DROPDOWN_LIMIT)
	const albums = s.albums.slice(0, DROPDOWN_LIMIT)
	const tracks = s.tracks.slice(0, DROPDOWN_LIMIT)
	const total = reviews.length + artists.length + albums.length + tracks.length

	// FIX-user-flow-state-consistency leg 3 — the dropdown branched on
	// `total === 0` alone, and so told the reader ‘q’ 검색 결과 없음 in three different situations: while the request was still in
	// flight (a false negative on every search, for the length of its round
	// trip), after it failed outright, and when the answer really was empty.
	// `s.loading` and `s.searchFailed` were both on the hook and neither was
	// read. Naming the state keeps the branch below one level deep.
	const dropState =
		!q.trim() ?
			'idle' :
			s.loading && total === 0 ?
				'loading' :
				s.searchFailed ?
					'failed' :
					total === 0 ?
						(searchedFor === q.trim() ? 'empty' : 'loading') :
						'results'
	// An empty query has nothing to list, so focus alone opens no dropdown.
	const dropOpen = open && dropState !== 'idle'

	// ARCH-entity-interaction-unify Step 3: album/track rows open the app-wide
	// overlay (no page) instead of navigating; close the dropdown on open.
	function openAlbumRow(a: AlbumHit) {
		if (!a.id)
			return
		openAlbum({ albumId: a.id, title: a.title, artist: a.artist ?? undefined, cover: a.cover, year: a.year ? Number.parseInt(a.year, 10) : null })
		setOpen(false)
		setMobOpen(false)
		inputRef.current?.blur()
	}
	function openTrackRow(t: TrackHit) {
		if (!t.albumId)
			return
		openTrackAlbum({ albumId: t.albumId, albumTitle: t.albumTitle, artist: t.artist, cover: t.cover })
		setOpen(false)
		setMobOpen(false)
		inputRef.current?.blur()
	}

	// flat keyboard targets (↑↓/Enter), in render order. Each entry is the row's
	// activation: navigate (reviews/artists) or open the overlay (albums/tracks);
	// null = a non-navigable row (id-less).
	const flatAction: (null | (() => void))[] = [
		...reviews.map(r => () => { window.location.href = reviewHref(r.slug) }),
		...artists.map(a => (a.id ? () => { window.location.href = artistHref(a.id!) } : null)),
		...albums.map(a => (a.id ? () => openAlbumRow(a) : null)),
		...tracks.map(t => (t.albumId ? () => openTrackRow(t) : null)),
	]

	// scroll the active row into view
	useEffect(() => {
		if (activeIdx < 0 || !wrapRef.current)
			return
		const el = wrapRef.current.querySelector(`[data-gsidx="${activeIdx}"]`)
		const box = el?.closest('.gs-drop-scroll')
		if (!el || !box)
			return
		const er = el.getBoundingClientRect()
		const br = box.getBoundingClientRect()
		if (er.bottom > br.bottom)
			box.scrollTop += er.bottom - br.bottom + 6
		else if (er.top < br.top)
			box.scrollTop -= br.top - er.top + 6
	}, [activeIdx])

	function onKeyDown(e: React.KeyboardEvent) {
		if (e.key === 'ArrowDown') {
			e.preventDefault()
			setOpen(true)
			setActiveIdx(i => Math.min(flatAction.length - 1, i + 1))
		}
		else if (e.key === 'ArrowUp') {
			e.preventDefault()
			setActiveIdx(i => Math.max(-1, i - 1))
		}
		else if (e.key === 'Enter') {
			e.preventDefault()
			const act = activeIdx >= 0 ? flatAction[activeIdx] : null
			if (act) {
				act()
				return
			}
			submitAll(q)
		}
		else if (e.key === 'Escape') {
			setOpen(false)
			setMobOpen(false)
			inputRef.current?.blur()
		}
	}

	// running cursor so each row's data-gsidx matches flatHref order
	let cursor = -1
	const idx = () => (cursor += 1)

	function onInput(e: React.ChangeEvent<HTMLInputElement>) {
		setQ(e.target.value)
		setOpen(true)
	}
	function onClear(e: React.MouseEvent) {
		e.preventDefault()
		setQ('')
		inputRef.current?.focus()
	}
	function onFootDown(e: React.MouseEvent) {
		e.preventDefault()
		submitAll(q)
	}

	// Tab moved focus out of the search. A null relatedTarget is a pointer press on
	// something unfocusable (or a button, in Safari) and is left to the outside-press
	// handler, so pressing a result never closes the list under it.
	function onBlur(e: React.FocusEvent) {
		const to = e.relatedTarget as Node | null
		if (!to || wrapRef.current?.contains(to))
			return
		setOpen(false)
		setMobOpen(false)
	}

	// Escape from a row or button inside the list; the field handles its own.
	function onWrapKeyDown(e: React.KeyboardEvent) {
		if (e.key !== 'Escape' || e.target === inputRef.current)
			return
		inputRef.current?.focus()
		setOpen(false)
	}

	function onMobClose() {
		setMobOpen(false)
		setOpen(false)
	}

	return (
		<div className={`gs-search${mobOpen ? ' gs-mob-open' : ''}`} ref={wrapRef} onBlur={onBlur} onKeyDown={onWrapKeyDown}>
			<button
				type="button"
				className="gs-mob-trigger"
				aria-label="검색 열기"
				onClick={() => setMobOpen(true)}
			>
				<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
					<circle cx="11" cy="11" r="7" />
					<path d="M21 21l-4.3-4.3" strokeLinecap="round" />
				</svg>
			</button>
			<label className={`gs-field${open ? ' is-open' : ''}`}>
				<svg className="gs-field-ic" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
					<circle cx="11" cy="11" r="7" />
					<path d="M21 21l-4.3-4.3" strokeLinecap="round" />
				</svg>
				<input
					ref={inputRef}
					id="gs-header-search"
					name="q"
					className="gs-input"
					value={q}
					placeholder="앨범, 아티스트, 곡"
					aria-label="검색"
					onChange={onInput}
					onFocus={() => setOpen(true)}
					onKeyDown={onKeyDown}
					role="combobox"
					aria-expanded={dropOpen}
					aria-controls="gs-drop"
				/>
				{q ?
					(
						<button
							type="button"
							className="gs-clear"
							aria-label="지우기"
							onMouseDown={onClear}
						>
							✕
						</button>
					) :
					<kbd className="gs-kbd mono">{apple ? '⌘K' : 'Ctrl K'}</kbd>}
			</label>
			{mobOpen && (
				<button
					type="button"
					className="gs-mob-close"
					aria-label="검색 닫기"
					onClick={onMobClose}
				>
					✕
				</button>
			)}

			{dropOpen && !onSearchPage && (
				<div className="gs-drop" id="gs-drop" role="listbox">
					<div className="gs-drop-scroll">
						{dropState === 'loading' && <DropNote lead="검색 중…" />}
						{dropState === 'failed' && <DropNote lead="검색하지 못했어요" sub="잠시 후 다시 시도해 주세요" />}
						{dropState === 'empty' && <DropNote lead={`‘${q.trim()}’ 검색 결과 없음`} />}
						{dropState === 'results' && (
									<div className="gs-drop-body">
										{reviews.length > 0 && (
											<Group label="평론" count={reviews.length}>
												{reviews.map((r) => {
													const i = idx()
													return (
														<ResultRow
															key={r.slug}
															name={r.album}
															src={r.cover}
															title={r.album}
															sub={[r.artist, r.year].filter(Boolean).join(' · ')}
															active={i === activeIdx}
															onHover={() => setActiveIdx(i)}
															idAttr={i}
															action={{ type: 'navigate', href: reviewHref(r.slug) }}
														/>
													)
												})}
											</Group>
										)}
										{artists.length > 0 && (
											<Group label="아티스트" count={artists.length}>
												{artists.map((a) => {
													const i = idx()
													return (
														<ResultRow
															key={a.id ?? a.name}
															name={a.name}
															src={a.cover}
															shape="circle"
															title={a.name}
															sub="아티스트"
															active={i === activeIdx}
															onHover={() => setActiveIdx(i)}
															idAttr={i}
															action={a.id ? { type: 'navigate', href: artistHref(a.id) } : { type: 'static' }}
														/>
													)
												})}
											</Group>
										)}
										{albums.length > 0 && (
											<Group label="앨범" count={albums.length}>
												{albums.map((a) => {
													const i = idx()
													return (
														<ResultRow
															key={a.id ?? a.title}
															name={a.title}
															src={a.cover}
															title={a.title}
															sub={[a.artist, a.year].filter(Boolean).join(' · ')}
															active={i === activeIdx}
															onHover={() => setActiveIdx(i)}
															idAttr={i}
															action={a.id ? { type: 'button', onClick: () => openAlbumRow(a) } : { type: 'static' }}
														/>
													)
												})}
											</Group>
										)}
										{tracks.length > 0 && (
											<Group label="곡" count={tracks.length}>
												{tracks.map((t) => {
													const i = idx()
													return (
														<ResultRow
															key={t.id ?? t.title}
															name={t.title}
															src={t.cover}
															title={t.title}
															sub={[t.artist, t.albumTitle].filter(Boolean).join(' · ')}
															active={i === activeIdx}
															onHover={() => setActiveIdx(i)}
															idAttr={i}
															action={t.albumId ? { type: 'button', onClick: () => openTrackRow(t) } : { type: 'static' }}
														/>
													)
												})}
											</Group>
										)}
									</div>
						)}
					</div>
					<button
						type="button"
						className="gs-drop-foot"
						onMouseDown={onFootDown}
					>
						<span className="mono gs-foot-all">
{`‘${q.trim()}’ 전체 결과 보기`}
<span aria-hidden="true"> →</span>
      </span>
						<span className="gs-foot-hints mono">
							<span>
<kbd className="gs-kbd sm">↑</kbd>
<kbd className="gs-kbd sm">↓</kbd>
{' '}
이동
       </span>
							<span>
<kbd className="gs-kbd sm">↵</kbd>
{' '}
선택
       </span>
							<span>
<kbd className="gs-kbd sm">esc</kbd>
{' '}
닫기
       </span>
						</span>
					</button>
				</div>
			)}
		</div>
	)
}
