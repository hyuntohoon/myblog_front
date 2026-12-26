// Sorting inside one bucket, for this window only: the web order is not changed.
import { LIB_SORT_OPTS, SORT_OPTS, sortAlbums } from '@lib/albumSort'
import type { SavedAt, SortMode } from '@lib/albumSort'
import type { BoardAlbum } from '@lib/buckets'

export type MiniSort = SortMode | 'name' | 'artist'
const SORT_KEY = 'mini:sort'
const TEXT_OPTS: { v: MiniSort, l: string }[] = [{ v: 'name', l: '이름' }, { v: 'artist', l: '아티스트' }]

export function sortOptions(library: boolean): { v: MiniSort, l: string }[] {
  const base = library ? LIB_SORT_OPTS : SORT_OPTS.map(o => o.v === 'manual' ? { v: o.v, l: '내 순서' } : o)
  return [...base, ...TEXT_OPTS]
}

function stored(): Record<string, MiniSort> {
  try {
    return JSON.parse(localStorage.getItem(SORT_KEY) ?? '{}') as Record<string, MiniSort>
  }
  catch {
    return {}
  }
}

export function readSort(bucketId: string, library: boolean): MiniSort {
  const value = stored()[bucketId]
  return sortOptions(library).some(o => o.v === value) ? value : library ? 'saved_desc' : 'manual'
}

export function writeSort(bucketId: string, sort: MiniSort): void {
  try {
    localStorage.setItem(SORT_KEY, JSON.stringify({ ...stored(), [bucketId]: sort }))
  }
  catch { /* storage unavailable: the choice lasts for this window only */ }
}

export function sortItems(items: BoardAlbum[], sort: MiniSort, savedAt: SavedAt): BoardAlbum[] {
  if (sort !== 'name' && sort !== 'artist')
    return sortAlbums(items, sort, savedAt)
  const key = (a: BoardAlbum) => sort === 'name' ? a.title : `${a.artist ?? '\uFFFF'} ${a.title}`
  return [...items].sort((a, b) => key(a).localeCompare(key(b), 'ko'))
}
