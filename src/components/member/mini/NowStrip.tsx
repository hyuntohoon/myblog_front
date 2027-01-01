// What is playing, kept under the bucket and queue lists so it can still be stopped.
import type { ReactNode } from 'react'
import { playbackSession } from '@lib/playback/session'
import { NextIcon, PauseIcon, PlayIcon } from './icons'

export function Hairline({ elapsedMs, durationMs }: { elapsedMs: number, durationMs: number | null }) {
  const share = durationMs ? Math.min(1, elapsedMs / durationMs) : 0
  return <div className="mini-hair" aria-hidden="true"><i style={{ transform: `scaleX(${share})` }} /></div>
}

interface Props {
  cover: string | null
  copy: ReactNode
  playing: boolean
  disabled: boolean
}

export default function NowStrip({ cover, copy, playing, disabled }: Props) {
  return (
    <div className="mini-strip-now" role="group" aria-label="지금 곡">
      <span className="mini-cover">{cover && <img src={cover} alt="" />}</span>
      {copy}
      <button type="button" className="mini-ic" disabled={disabled} aria-label={playing ? '일시정지' : '재생'} onClick={() => void playbackSession.togglePlay()}>
        {playing ? <PauseIcon /> : <PlayIcon />}
      </button>
      <button type="button" className="mini-ic" disabled={disabled} aria-label="다음 곡" onClick={() => void playbackSession.next()}><NextIcon /></button>
    </div>
  )
}
