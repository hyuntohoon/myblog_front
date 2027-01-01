// The site's own queue list (play from a row, drag to reorder, remove), opened at
// the song that is playing.
import { useEffect, useRef } from 'react'
import { nonCoalescingBlocked, playbackSession } from '@lib/playback/session'
import { bucketStore, useBucketStore } from '@lib/pocketBuckit/bucketStore'
import { PlaybackQueue, usePlaybackViewModel } from '../playback/PlaybackPanel'
import { PlayIcon } from './icons'

export default function QueueView({ playing }: { playing: boolean }) {
  const model = usePlaybackViewModel()
  const { tree, loading, error } = useBucketStore()
  const list = useRef<HTMLDivElement>(null)
  const first = model.queue[0]

  // Same rule as the picker: a changed queue re-read while playing restarts the song.
  useEffect(() => {
    if (!playing || tree == null)
      void bucketStore.ensureFresh(!playing)
  }, [])

  // Once, when the rows are there: after that the list stays where it was scrolled.
  const placed = useRef(false)
  useEffect(() => {
    const row = placed.current ? null : list.current?.querySelector('[data-current]')
    if (!row)
      return
    placed.current = true
    row.scrollIntoView?.({ block: 'start' })
  }, [model.queue, model.state.currentItemId])

  return (
    <section className="mini-list" aria-label="대기열">
      <div className="mini-head">
        <h1>대기열</h1>
        {first && (
          <button
	type="button"
	className="mini-ic"
	aria-label="처음부터 전체 재생"
	title="처음부터 전체 재생"
	disabled={nonCoalescingBlocked(model.state)}
	onClick={() => void playbackSession.playAt(first.itemId)}
          >
            <PlayIcon />
          </button>
        )}
      </div>
      {first ?
        <div className="mini-queue pb-scope" ref={list}><PlaybackQueue model={model} removable windowed /></div> :
        (
          <p className="mini-pick-empty">
            {error ? '대기열을 불러오지 못했어요' : tree == null || loading ? '불러오는 중…' : '대기열이 비어 있어요'}
            {error && <button type="button" onClick={() => void bucketStore.ensureFresh(true)}>다시 시도</button>}
          </p>
        )}
    </section>
  )
}
