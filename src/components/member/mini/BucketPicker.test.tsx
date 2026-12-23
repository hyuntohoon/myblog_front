import type { BoardAlbum, BoardBucket } from '@lib/buckets'
import { describe, expect, it } from 'vitest'
import { pickGroups } from './BucketPicker'

const item = (itemType: string, id: string) => ({ itemId: id, itemType, albumId: itemType === 'album' ? id : null, trackId: itemType === 'track' || itemType === 'playback' ? id : null }) as BoardAlbum
const bucket = (name: string, kind: string, albums: BoardAlbum[], children: BoardBucket[] = []) => ({ id: name, name, kind, albums, children }) as BoardBucket

describe('pickGroups', () => {
  it('puts the queue first and keeps only what can be played', () => {
    const groups = pickGroups([
      bucket('평론', 'review', [item('album', 'a'), item('artist', 'x'), item('review', 'r')], [bucket('곡', 'review', [item('track', 't')])]),
      bucket('빈 버킷', 'review', [item('artist', 'y')]),
      bucket('Playback', 'playback_queue', [item('playback', 'q')]),
    ])
    expect(groups.map(g => [g.name, g.items.map(i => i.itemId)])).toEqual([
      ['재생 대기열', ['q']],
      ['평론', ['a']],
      ['평론 / 곡', ['t']],
    ])
  })
})
