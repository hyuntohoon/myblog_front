// BUG-20: `isManualAddTarget` is the single owner of "may a user manually
// add/move an item into this bucket?" — before this function existed, three
// call sites enforced the spotify_library exclusion independently (two by
// hardcoding the string literal, one via SLIB_KIND) and a fourth (LikedBoard's
// promote-to-bucket flow) omitted it entirely, letting a member write into the
// sync-owned mirror bucket. This pins the one predicate every "add to bucket"
// surface must route through.
import type { BoardBucket } from './buckets'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { apiFetch } from '@lib/api'
import { DuplicateItemError, isManualAddTarget, reorderItems, SLIB_KIND } from './buckets'

vi.mock('@lib/api', () => ({ apiFetch: vi.fn() }))

function bucket(over: Partial<BoardBucket> = {}): BoardBucket {
  return {
    id: 'b',
    name: 'b',
    color: null,
    isDone: false,
    kind: 'review',
    type: 'general',
    isPublic: false,
    researchMode: 'off',
    albums: [],
    children: [],
    ...over,
  }
}

describe('isManualAddTarget', () => {
  it('rejects the spotify_library mirror bucket', () => {
    expect(isManualAddTarget(bucket({ kind: SLIB_KIND }))).toBe(false)
  })

  it('accepts a normal review bucket', () => {
    expect(isManualAddTarget(bucket({ kind: 'review' }))).toBe(true)
  })

  it('accepts an artist-type bucket (type is orthogonal to kind)', () => {
    expect(isManualAddTarget(bucket({ kind: 'review', type: 'artist' }))).toBe(true)
  })

  it('accepts the playback-queue bucket (system-owned via type, not kind)', () => {
    expect(isManualAddTarget(bucket({ kind: 'playback_queue', type: 'playback' }))).toBe(true)
  })
})

describe('reorderItems', () => {
  beforeEach(() => vi.mocked(apiFetch).mockReset())

  it('reports a 409 as a duplicate', async () => {
    vi.mocked(apiFetch).mockResolvedValue(new Response(JSON.stringify({ detail: 'Item already in this bucket' }), { status: 409 }))
    await expect(reorderItems([])).rejects.toBeInstanceOf(DuplicateItemError)
  })

  it('does not call a system bucket\'s 409 a duplicate', async () => {
    vi.mocked(apiFetch).mockResolvedValue(new Response(JSON.stringify({ detail: 'System bucket' }), { status: 409 }))
    await expect(reorderItems([])).rejects.not.toBeInstanceOf(DuplicateItemError)
  })

  it('does not call any other failure a duplicate', async () => {
    vi.mocked(apiFetch).mockResolvedValue(new Response(null, { status: 500 }))
    await expect(reorderItems([])).rejects.not.toBeInstanceOf(DuplicateItemError)
  })
})
