// Start something from my buckets without opening the site. Albums and tracks
// replace the playback queue (the site's ▶); queue rows play from where they are.
import { useEffect, useState } from 'react'
import type { BoardAlbum, BoardBucket } from '@lib/buckets'
import { PLAYBACK_KIND } from '@lib/buckets'
import { playbackSession  } from '@lib/playback/session'
import type { UndoOutcome } from '@lib/playback/session'
import { bucketStore, useBucketStore } from '@lib/pocketBuckit/bucketStore'
import { isRemoteOnly } from '@lib/playback/remoteOnly'
import { hasPlayableDevice, NO_SPOTIFY_MESSAGE } from '@lib/spotifyPlayback'

export interface PickNotice {
  message: string
  undo: (() => Promise<UndoOutcome>) | null
  openSpotify?: boolean
}

export interface PickGroup {
  id: string
  name: string
  queue: boolean
  items: BoardAlbum[]
}

function playable(item: BoardAlbum) {
  return (item.itemType === 'album' && !!item.albumId) || (item.itemType === 'track' && !!item.trackId)
}

/** Buckets that hold something to play, the queue first, nested ones named by path. */
export function pickGroups(tree: BoardBucket[] | null): PickGroup[] {
  const groups: PickGroup[] = []
  const walk = (buckets: BoardBucket[], path: string) => {
    for (const bucket of buckets) {
      const queue = bucket.kind === PLAYBACK_KIND
      const items = queue ? bucket.albums : bucket.albums.filter(playable)
      const name = path ? `${path} / ${bucket.name}` : bucket.name
      if (items.length > 0)
        groups.push({ id: bucket.id, name: queue ? '재생 대기열' : name, queue, items })
      walk(bucket.children, name)
    }
  }
  walk(tree ?? [], '')
  return groups.sort((a, b) => Number(b.queue) - Number(a.queue))
}

interface Props {
  idle: boolean
  playing: boolean
  busy: boolean
  onNotice: (notice: PickNotice | null) => void
  onPlayed: () => void
}

export default function BucketPicker({ idle, playing, busy, onNotice, onPlayed }: Props) {
  const { tree, loading, error } = useBucketStore()
  const [selected, setSelected] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const groups = pickGroups(tree)
  const group = groups.find(g => g.id === selected) ?? groups[0]

  // The site is another browser profile, so re-read on open. Not while playing:
  // a changed queue would be re-sent to Spotify and restart the song.
  useEffect(() => {
    if (!playing || tree == null)
      void bucketStore.ensureFresh(!playing)
  }, [])

  const pick = async (item: BoardAlbum) => {
    onNotice(null)
    setPending(true)
    try {
      if (group?.queue) {
        await playbackSession.playAt(item.itemId)
        onPlayed()
        return
      }
      // Checked before the replace: a queue must not be swapped for nothing.
      if (isRemoteOnly() && !await hasPlayableDevice()) {
        onNotice({ message: NO_SPOTIFY_MESSAGE, undo: null, openSpotify: true })
        return
      }
      const outcome = await playbackSession.replaceQueueAndPlay(item.itemType === 'album' ?
        { kind: 'album', albumId: item.albumId as string, title: item.title } :
        { kind: 'track', trackId: item.trackId as string, title: item.title })
      const message = outcome.ok ?
        `재생 대기열을 "${item.title}"(으)로 바꿨어요` :
        outcome.undo ? `대기열은 바뀌었지만 재생하지 못했어요. ${outcome.message}` : outcome.message
      onNotice({ message, undo: outcome.undo })
      if (outcome.ok)
        onPlayed()
    }
    finally {
      setPending(false)
    }
  }

  return (
    <section className="mini-pick" aria-label="내 버킷">
      {idle && (
<p className="mini-pick-head">
<strong>재생 중인 곡이 없어요</strong>
<a href="spotify:">Spotify 열기</a>
</p>
)}
      {groups.length === 0 && (
        <p className="mini-pick-empty">
          {error ? '버킷을 불러오지 못했어요' : tree == null || loading ? '버킷을 불러오는 중…' : '재생할 앨범이나 곡이 든 버킷이 없어요'}
          {error && <button type="button" onClick={() => void bucketStore.ensureFresh(true)}>다시 시도</button>}
        </p>
      )}
      {group && (
        <>
          <div className="mini-chips">
            {groups.map(g => (
              <button key={g.id} type="button" aria-pressed={g.id === group.id} onClick={() => setSelected(g.id)}>{g.name}</button>
            ))}
          </div>
          <ul className="mini-items">
            {group.items.map(item => (
              <li key={item.itemId}>
                <button type="button" disabled={busy || pending} title={item.title} onClick={() => void pick(item)}>
                  <span className="mini-cover">{item.cover && <img src={item.cover} alt="" />}</span>
                  <span className="mini-copy">
                    <span className="mini-title">{item.title}</span>
                    <span className="mini-artist">
                      {item.itemType === 'album' ? '앨범' : '곡'}
                      {item.artist && ` · ${item.artist}`}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}
