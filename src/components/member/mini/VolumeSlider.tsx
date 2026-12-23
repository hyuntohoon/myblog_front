// The playing device's volume. Plenty of speakers and TVs refuse it, which says
// nothing about the account, so it is only a line of text here.
import { useState } from 'react'
import { playbackSession } from '@lib/playback/session'
import { VolumeIcon } from './icons'

interface Props {
  percent: number | null
  disabled: boolean
}

export default function VolumeSlider({ percent, disabled }: Props) {
  const [refused, setRefused] = useState(false)

  const set = async (next: number) => {
    setRefused(false)
    const result = await playbackSession.setMode({ kind: 'volume', percent: next })
    if (result && !result.ok && result.reason === 'unsupported-on-device')
      setRefused(true)
  }

  return (
    <div className="mini-volume">
      <VolumeIcon />
      <input
	type="range"
	aria-label="음량"
	min={0}
	max={100}
	value={percent ?? 0}
	disabled={disabled || percent == null}
	onChange={e => void set(Number(e.target.value))}
      />
      {refused && <small role="status">이 기기는 음량 조절이 안 돼요</small>}
    </div>
  )
}
