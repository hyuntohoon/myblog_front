// The albums of an opened genre: four covers in a row, the rest on request.
import type { GenreAlbum } from '@lib/genres'
import { CatalogAlbumCardAdapter } from '@components/shared/CatalogAlbumCardAdapter'
import { openAlbum } from '@lib/entityLinks'
import { fetchGenreAlbums } from '@lib/genres'
import { useCallback, useEffect, useRef, useState } from 'react'

const ROW = 4
// More than a row, so that dropping a repeated release still leaves four.
const FIRST = 8
const PAGE = 12

/** The catalogue can hold one release under two ids; show the first of them. */
function withoutRepeats(albums: GenreAlbum[]): GenreAlbum[] {
	const seen = new Set<string>()
	return albums.filter((al) => {
		const key = `${al.title}\n${al.artist_names?.[0] ?? ''}`.toLocaleLowerCase()
		return !seen.has(key) && !!seen.add(key)
	})
}

function GenreAlbumCard({ al }: { al: GenreAlbum }) {
	const artist = (al.artist_names ?? []).join(', ')
	const year = al.release_date ? Number(al.release_date.slice(0, 4)) : null
	return (
		<CatalogAlbumCardAdapter
			data={{ catalogAlbumId: al.id, spotifyAlbumId: null, title: al.title, artist, artistId: null, cover: al.cover_url ?? null, year: null }}
			layout="grid"
			capabilities={{ open: () => openAlbum({ albumId: al.id, title: al.title, artist, cover: al.cover_url, year }) }}
		/>
	)
}

export function GenreAlbums({ slug, count }: { slug: string, count: number }) {
	const [albums, setAlbums] = useState<GenreAlbum[]>([])
	const [total, setTotal] = useState<number | null>(null)
	const [open, setOpen] = useState(false)
	const [status, setStatus] = useState<'idle' | 'loading' | 'error'>('idle')
	const root = useRef<HTMLElement>(null)
	const alive = useRef(true)

	const load = useCallback(async (limit: number, offset: number) => {
		setStatus('loading')
		try {
			const page = await fetchGenreAlbums(slug, limit, offset)
			if (!alive.current)
				return
			setAlbums(prev => offset === 0 ? page.items : [...prev, ...page.items])
			setTotal(page.total)
			setStatus('idle')
		}
		catch {
			if (alive.current)
				setStatus('error')
		}
	}, [slug])

	// 모두 펼치기 opens every genre at once, so each one waits until it is near the screen.
	useEffect(() => {
		alive.current = true
		const watcher = new IntersectionObserver((entries) => {
			if (entries.some(entry => entry.isIntersecting)) {
				watcher.disconnect()
				void load(FIRST, 0)
			}
		}, { rootMargin: '400px' })
		if (root.current)
			watcher.observe(root.current)
		return () => {
			alive.current = false
			watcher.disconnect()
		}
	}, [load])

	if (total === 0)
		return null
	const all = withoutRepeats(albums)
	const shown = open ? all : all.slice(0, ROW)
	const more = total !== null && (shown.length < all.length || albums.length < total)
	const showMore = () => {
		setOpen(true)
		if (total !== null && albums.length < total)
			void load(PAGE, albums.length)
	}

	return (
		<section ref={root} className="gm-albums" aria-label="이 장르의 앨범">
			<h3 className="gm-albums-title">이 장르의 앨범</h3>
			{total === null && status !== 'error' && (
				<div className="gm-albums-list" aria-hidden="true">
					{Array.from({ length: Math.min(ROW, count) }, (_, i) => <span key={i} className="gm-albums-ph" />)}
				</div>
			)}
			{shown.length > 0 && (
				<div className={`gm-albums-list${open ? ' is-open' : ''}`}>
					{shown.map(al => <GenreAlbumCard key={al.id} al={al} />)}
				</div>
			)}
			{status === 'error' ?
				(
					<div className="gm-albums-more" role="status">
						<p className="gm-albums-err">앨범을 불러오지 못했어요.</p>
						<button type="button" className="mono" onClick={() => void load(albums.length ? PAGE : FIRST, albums.length)}>다시 시도</button>
					</div>
				) :
				more && (
					<div className="gm-albums-more">
						<button type="button" className="mono" onClick={showMore} disabled={status === 'loading'}>앨범 더 보기</button>
					</div>
				)}
		</section>
	)
}
