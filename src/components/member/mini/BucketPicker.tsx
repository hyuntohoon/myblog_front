// Start something from my buckets without opening the site. An album opens its
// songs first; playing replaces the playback queue (the site's ▶).
import type { ReactNode } from 'react'
import { useEffect, useState } from 'react'
import type { BoardAlbum, BoardBucket } from '@lib/buckets'
import { PLAYBACK_KIND, SLIB_KIND } from '@lib/buckets'
import { playbackSession } from '@lib/playback/session'
import type { ReplaceIntent, UndoOutcome } from '@lib/playback/session'
import { bucketStore, useBucketStore } from '@lib/pocketBuckit/bucketStore'
import { isRemoteOnly } from '@lib/playback/remoteOnly'
import { hasPlayableDevice, NO_SPOTIFY_MESSAGE } from '@lib/spotifyPlayback'
import AlbumTracks from './AlbumTracks'
import { useMiniLibrary } from './useMiniLibrary'
import { readSort, sortItems, sortOptions, writeSort } from './bucketSort'
import type { MiniSort } from './bucketSort'
import { DownIcon, PlayIcon, RefreshIcon, SortIcon } from './icons'

const BUCKET_KEY = 'mini:bucket'

function readBucket(): string | null {
  try {
    return localStorage.getItem(BUCKET_KEY)
  }
  catch {
    return null
  }
}

export interface PickNotice {
  message: string
  undo: (() => Promise<UndoOutcome>) | null
  openSpotify?: boolean
}

export interface PickGroup {
  id: string
  name: string
  items: BoardAlbum[]
  /** The Spotify-library bucket: synced, and listed even while empty. */
  library: boolean
}

function playable(item: BoardAlbum) {
  return (item.itemType === 'album' && !!item.albumId) || (item.itemType === 'track' && !!item.trackId)
}

/** Buckets that hold something to play, nested ones named by path. The queue has its own view. */
export function pickGroups(tree: BoardBucket[] | null): PickGroup[] {
  const groups: PickGroup[] = []
  const walk = (buckets: BoardBucket[], path: string) => {
    for (const bucket of buckets) {
      const items = bucket.kind === PLAYBACK_KIND ? [] : bucket.albums.filter(playable)
      const name = path ? `${path} / ${bucket.name}` : bucket.name
      const library = bucket.kind === SLIB_KIND
      if (items.length > 0 || library)
        groups.push({ id: bucket.id, name, items, library })
      walk(bucket.children, name)
    }
  }
  walk(tree ?? [], '')
  return groups
}

function syncedAt(iso: string | null | undefined): string {
  if (!iso)
    return '아직 불러오지 않았어요'
  const at = new Date(iso)
  const time = at.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false })
  return `마지막 새로고침 ${at.toDateString() === new Date().toDateString() ? time : `${at.getMonth() + 1}/${at.getDate()} ${time}`}`
}

interface Props {
  idle: boolean
  playing: boolean
  busy: boolean
  onNotice: (notice: PickNotice | null) => void
  /** The opened album. The caller holds it: its back button and Esc leave it first. */
  album: BoardAlbum | null
  onAlbum: (album: BoardAlbum) => void
  /** Beside the idle line: with nothing playing there is no other place for it. */
  output: ReactNode
  onPlayed: () => void
}

export default function BucketPicker({ idle, playing, busy, onNotice, album, onAlbum, output, onPlayed }: Props) {
  const { tree, loading, error } = useBucketStore()
  const [selected, setSelected] = useState(readBucket)
  const [pending, setPending] = useState(false)
  const groups = pickGroups(tree)
  const group = groups.find(g => g.id === selected) ?? groups[0]
  const library = useMiniLibrary(Boolean(group?.library))
  const [, setSortTick] = useState(0)
  const sort = group ? readSort(group.id, group.library) : 'manual'
  const savedAt = new Map(library.state?.albums.map(a => [a.album_id, a.spotify_added_at]))
  const items = group ? sortItems(group.items, sort, a => savedAt.get(a.albumId ?? '') ?? null) : []

  // The site is another browser profile, so re-read on open. Not while playing:
  // a changed queue would be re-sent to Spotify and restart the song.
  useEffect(() => {
    if (!playing || tree == null)
      void bucketStore.ensureFresh(!playing)
  }, [])

  const play = async (intent: ReplaceIntent) => {
    onNotice(null)
    setPending(true)
    try {
      // Checked before the replace: a queue must not be swapped for nothing.
      if (isRemoteOnly() && !await hasPlayableDevice()) {
        onNotice({ message: NO_SPOTIFY_MESSAGE, undo: null, openSpotify: true })
        return
      }
      const outcome = await playbackSession.replaceQueueAndPlay(intent)
      // A play that worked shows itself; only a failure is worth a line.
      if (!outcome.ok) {
        const message = outcome.undo ? `대기열은 바뀌었지만 재생하지 못했어요. ${outcome.message}` : outcome.message
        onNotice({ message, undo: outcome.undo })
      }
      if (outcome.ok)
        onPlayed()
    }
    finally {
      setPending(false)
    }
  }

  const playItem = (item: BoardAlbum) => void play(item.itemType === 'album' ?
    { kind: 'album', albumId: item.albumId as string, title: item.title } :
    { kind: 'track', trackId: item.trackId as string, title: item.title })
  const select = (id: string) => {
    setSelected(id)
    try {
      localStorage.setItem(BUCKET_KEY, id)
    }
    catch { /* storage unavailable: the choice lasts for this window only */ }
  }

  if (album) {
    return (
      <section className="mini-list" aria-label="수록곡">
        <AlbumTracks album={album} disabled={busy || pending} onPlay={intent => void play(intent)} />
      </section>
    )
  }

  return (
    <section className="mini-list" aria-label="내 버킷">
      {idle && (
        <div className="mini-pick-head">
          <strong>재생 중인 곡이 없어요</strong>
          <a href="spotify:">Spotify 열기</a>
          {output}
        </div>
      )}
      {groups.length === 0 && (
        <p className="mini-pick-empty">
          {error ? '버킷을 불러오지 못했어요' : tree == null || loading ? '불러오는 중…' : '재생할 버킷이 없어요'}
          {error && <button type="button" onClick={() => void bucketStore.ensureFresh(true)}>다시 시도</button>}
        </p>
      )}
      {group && (
        <>
          <div className="mini-head">
            <span className="mini-bucket">
              <select aria-label="버킷" value={group.id} onChange={e => select(e.target.value)}>
                {groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
              </select>
              <DownIcon />
            </span>
            <span className="mini-ic mini-sort" title="정렬">
              <SortIcon />
              <select
	aria-label="정렬"
	value={sort}
	onChange={(e) => {
                  writeSort(group.id, e.target.value as MiniSort)
                  setSortTick(n => n + 1)
                }}
              >
                {sortOptions(group.library).map(o => <option key={o.v} value={o.v}>{o.l}</option>)}
              </select>
            </span>
          </div>
          {group.library && library.owner && (
            <div className="mini-sync">
              <span>
                {library.failed ? '새로고침하지 못했어요' : library.state?.needs_reauth ? 'Spotify를 다시 연결해 주세요' : syncedAt(library.state?.sync_finished_at)}
              </span>
              <button type="button" className="mini-ic" aria-label="새로고침" title="새로고침" aria-busy={library.syncing} disabled={library.syncing} onClick={() => void library.sync()}><RefreshIcon /></button>
            </div>
          )}
          {items.length === 0 && <p className="mini-pick-empty">아직 저장한 앨범이 없어요</p>}
          <ul className="mini-items">
            {items.map(item => (
              <li key={item.itemId}>
                <button type="button" className="mini-item" disabled={busy || pending} title={item.title} onClick={() => item.itemType === 'album' ? onAlbum(item) : playItem(item)}>
                  <span className="mini-cover">{item.cover && <img src={item.cover} alt="" />}</span>
                  <span className="mini-copy">
                    <span className="mini-title">{item.title}</span>
                    <span className="mini-artist">{[item.itemType !== 'album' && '곡', item.artist].filter(Boolean).join(' · ')}</span>
                  </span>
                </button>
                <button type="button" className="mini-ic mini-go" disabled={busy || pending} aria-label={`${item.title} 재생`} title="재생" onClick={() => playItem(item)}><PlayIcon /></button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}
