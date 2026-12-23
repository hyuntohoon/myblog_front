import { beforeEach, describe, expect, it } from 'vitest'
import type { BoardAlbum } from '@lib/buckets'
import { readSort, sortItems, writeSort } from './bucketSort'

const item = (title: string, artist: string, releaseDate: string | null) => ({ itemId: title, albumId: title, title, artist, releaseDate }) as BoardAlbum
const items = [item('나', 'B', '2020-01-01'), item('가', 'C', null), item('다', 'A', '2024-01-01')]
const titles = (list: BoardAlbum[]) => list.map(a => a.title)

describe('mini bucket sort', () => {
  beforeEach(() => localStorage.clear())

  it('sorts by name, artist, release and saved time without touching the source', () => {
    expect(titles(sortItems(items, 'name', () => null))).toEqual(['가', '나', '다'])
    expect(titles(sortItems(items, 'artist', () => null))).toEqual(['다', '나', '가'])
    expect(titles(sortItems(items, 'newest', () => null))).toEqual(['다', '나', '가'])
    expect(titles(sortItems(items, 'saved_desc', a => a.title === '가' ? '2026-01-01' : null))).toEqual(['가', '나', '다'])
    expect(titles(items)).toEqual(['나', '가', '다'])
  })

  it('remembers per bucket and rejects a choice the bucket does not offer', () => {
    expect(readSort('lib', true)).toBe('saved_desc')
    writeSort('b1', 'name')
    expect(readSort('b1', false)).toBe('name')
    writeSort('b1', 'saved_desc')
    expect(readSort('b1', false)).toBe('manual')
  })
})
