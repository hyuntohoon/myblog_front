// Album ordering inside a bucket, shared by the web board and the mini player.
import type { BoardAlbum } from '@lib/buckets'

export type SortMode = 'manual' | 'newest' | 'oldest' | 'popular' | 'saved_desc' | 'saved_asc'

export const SORT_OPTS: { v: SortMode, l: string }[] = [
  { v: 'manual', l: '내 순서' },
  { v: 'newest', l: '최신순' },
  { v: 'oldest', l: '오래된순' },
  { v: 'popular', l: '인기순' },
]
export const LIB_SORT_OPTS: { v: SortMode, l: string }[] = [
  { v: 'saved_desc', l: '최근 저장순' },
  { v: 'saved_asc', l: '오래된 저장순' },
  { v: 'newest', l: '최신 발매순' },
  { v: 'oldest', l: '오래된 발매순' },
  { v: 'popular', l: '인기순' },
]
// Spotify saved time (ISO) of an album, for the library's saved_* sorts. Absent
// outside the library bucket — those sorts are never offered there.
export type SavedAt = (a: BoardAlbum) => string | null

// Stable sort by the active mode (original order preserved on ties / for 'manual').
// Missing release dates / popularity / saved times sink to the end regardless of
// direction.
export function sortAlbums(albums: BoardAlbum[], sort: SortMode, savedAt?: SavedAt): BoardAlbum[] {
  if (sort === 'manual')
    return albums
  return albums
    .map((a, i) => ({ a, i }))
    .sort((x, y) => {
      if (sort === 'popular') {
        const px = x.a.popularity ?? null
        const py = y.a.popularity ?? null
        if (px == null || py == null)
          return (px == null ? 1 : 0) - (py == null ? 1 : 0) || x.i - y.i
        return py - px || x.i - y.i // higher popularity first
      }
      const saved = sort === 'saved_desc' || sort === 'saved_asc'
      const key = (a: BoardAlbum) => (saved ? (savedAt?.(a) ?? '') : a.releaseDate) || ''
      const dx = key(x.a)
      const dy = key(y.a)
      if (!dx || !dy)
        return (dx ? 0 : 1) - (dy ? 0 : 1) || x.i - y.i
      if (dx === dy)
        return x.i - y.i
      // ISO date/time strings (all UTC from the server) sort lexically.
      const desc = sort === 'newest' || sort === 'saved_desc'
      return desc ? (dx < dy ? 1 : -1) : (dx < dy ? -1 : 1)
    })
    .map(w => w.a)
}
