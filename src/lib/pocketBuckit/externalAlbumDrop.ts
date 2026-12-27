import type { BoardBucket } from '@lib/buckets'
import { isManualAddTarget, PLAYBACK_TYPE } from '@lib/buckets'

interface ExternalAlbumDropOps {
  addAlbum: (bucketId: string, albumId: string) => Promise<{ conflict: boolean }>
  expandArtists: (bucketId: string, source: { albumId: string }) => Promise<{ added: unknown[] }>
  expandTracks: (bucketId: string, albumId: string) => Promise<unknown[]>
}

/** Domain routing for a Home/Pocket external album copy, kept pure for parity tests. */
export async function completeExternalAlbumDrop(
  target: BoardBucket,
  albumId: string,
  title: string,
  ops: ExternalAlbumDropOps,
): Promise<string | null> {
  if (!isManualAddTarget(target))
    return null
  if (target.type === PLAYBACK_TYPE) {
    const added = await ops.expandTracks(target.id, albumId)
    return added.length > 0 ? `${added.length}곡을 대기열에 담았어요` : '이 앨범은 아직 곡 정보가 없어요'
  }
  if (target.type === 'artist') {
    const out = await ops.expandArtists(target.id, { albumId })
    return out.added.length > 0 ? `아티스트 ${out.added.length}명을 담았어요` : '담을 새 아티스트가 없어요'
  }
  const out = await ops.addAlbum(target.id, albumId)
  return out.conflict ? '이미 담겨 있어요' : `${title} 담았어요`
}

interface ExternalTrackDropOps {
  addTrack: (bucketId: string, trackId: string) => Promise<{ conflict: boolean }>
  expandArtists: (bucketId: string, source: { albumId: string } | { trackId: string }) => Promise<{ added: unknown[] }>
  queueTrack: (bucketId: string, trackId: string) => Promise<unknown>
}

/** The song twin. An artist bucket takes the parent album's artists when it is known, as the board does. */
export async function completeExternalTrackDrop(
  target: BoardBucket,
  track: { trackId: string, albumId: string | null, title: string },
  ops: ExternalTrackDropOps,
): Promise<string | null> {
  if (!isManualAddTarget(target))
    return null
  if (target.type === PLAYBACK_TYPE) {
    await ops.queueTrack(target.id, track.trackId)
    return '대기열에 담았어요'
  }
  if (target.type === 'artist') {
    const out = await ops.expandArtists(target.id, track.albumId ? { albumId: track.albumId } : { trackId: track.trackId })
    return out.added.length > 0 ? `아티스트 ${out.added.length}명을 담았어요` : '담을 새 아티스트가 없어요'
  }
  const out = await ops.addTrack(target.id, track.trackId)
  return out.conflict ? '이미 담겨 있어요' : `${track.title} 담았어요`
}
