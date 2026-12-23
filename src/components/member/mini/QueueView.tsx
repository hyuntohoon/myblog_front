// The site's own queue list (play from a row, drag to reorder, remove).
import { useEffect } from 'react'
import { bucketStore, useBucketStore } from '@lib/pocketBuckit/bucketStore'
import { PlaybackQueue, usePlaybackViewModel } from '../playback/PlaybackPanel'

export default function QueueView({ playing }: { playing: boolean }) {
  const model = usePlaybackViewModel()
  const { tree, loading, error } = useBucketStore()

  // Same rule as the picker: a changed queue re-read while playing restarts the song.
  useEffect(() => {
    if (!playing || tree == null)
      void bucketStore.ensureFresh(!playing)
  }, [])

  return (
    <section className="mini-queue pb-scope" aria-label="대기열">
      {model.queue.length > 0 ?
        <PlaybackQueue model={model} removable /> :
        (
          <p className="mini-pick-empty">
            {error ? '대기열을 불러오지 못했어요' : tree == null || loading ? '대기열을 불러오는 중…' : '재생 대기열이 비어 있어요'}
            {error && <button type="button" onClick={() => void bucketStore.ensureFresh(true)}>다시 시도</button>}
          </p>
        )}
    </section>
  )
}
