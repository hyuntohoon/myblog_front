// An opened album: play all of it, or tick the songs to queue.
import { useEffect, useState } from 'react'
import {  fetchAlbumDetail } from '@lib/albumDetail'
import type { AlbumDetail } from '@lib/albumDetail'
import type { BoardAlbum } from '@lib/buckets'
import type { ReplaceIntent } from '@lib/playback/session'

interface Props {
  album: BoardAlbum
  disabled: boolean
  onBack: () => void
  onPlay: (intent: ReplaceIntent, label: string) => void
}

function length(seconds: number | null): string {
  return seconds == null ? '' : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

export default function AlbumTracks({ album, disabled, onBack, onPlay }: Props) {
  const [detail, setDetail] = useState<AlbumDetail | null | undefined>(undefined)
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let live = true
    setDetail(undefined)
    void fetchAlbumDetail(album.albumId as string).then(d => live && setDetail(d))
    return () => {
      live = false
    }
  }, [album.albumId, attempt])

  const tracks = detail?.tracks ?? []
  // Album order, whatever order they were ticked in.
  const chosen = tracks.filter(t => picked.has(t.id)).map(t => t.id)
  const toggle = (id: string) => setPicked((old) => {
    const next = new Set(old)
    if (!next.delete(id))
      next.add(id)
    return next
  })

  return (
    <div className="mini-album">
      <div className="mini-album-head">
        <button type="button" aria-label="목록으로" onClick={onBack}>‹</button>
        <span className="mini-cover">{album.cover && <img src={album.cover} alt="" />}</span>
        <span className="mini-copy">
          <span className="mini-title">{album.title}</span>
          <span className="mini-artist">{[album.artist, tracks.length > 0 && `${tracks.length}곡`].filter(Boolean).join(' · ')}</span>
        </span>
      </div>
      <div className="mini-album-play">
        <button type="button" className="is-main" disabled={disabled} onClick={() => onPlay({ kind: 'album', albumId: album.albumId as string, title: album.title }, album.title)}>▶ 전체 재생</button>
        <button type="button" disabled={disabled || chosen.length === 0} onClick={() => onPlay({ kind: 'tracks', trackIds: chosen, title: album.title }, `${album.title} ${chosen.length}곡`)}>
          선택 재생
          {chosen.length > 0 && ` (${chosen.length})`}
        </button>
      </div>
      {detail === undefined && <p className="mini-pick-empty">수록곡을 불러오는 중…</p>}
      {detail === null && (
        <p className="mini-pick-empty">
          수록곡을 불러오지 못했어요
          <button type="button" onClick={() => setAttempt(n => n + 1)}>다시 시도</button>
        </p>
      )}
      <ul className="mini-tracks">
        {tracks.map((t, i) => (
          <li key={t.id}>
            <label data-off={!t.spotify_id || undefined}>
              <input type="checkbox" checked={picked.has(t.id)} disabled={!t.spotify_id} onChange={() => toggle(t.id)} />
              <span className="mini-track-name">{`${t.track_no ?? i + 1}. ${t.title}`}</span>
              <span>{length(t.duration_sec)}</span>
            </label>
          </li>
        ))}
      </ul>
    </div>
  )
}
