// The playing device's volume. Plenty of speakers and TVs refuse it, which says
// nothing about the account, so a line of text takes the slider's place.
import { playbackSession } from '@lib/playback/session'
import { VolumeIcon } from './icons'

interface Props {
  percent: number | null
  disabled: boolean
  refused: boolean
  onRefused: () => void
}

export default function VolumeSlider({ percent, disabled, refused, onRefused }: Props) {
  const set = async (next: number) => {
    const result = await playbackSession.setMode({ kind: 'volume', percent: next })
    if (result && !result.ok && result.reason === 'unsupported-on-device')
      onRefused()
  }

  if (refused)
    return <p className="mini-volume" role="status">이 기기는 볼륨을 조절할 수 없어요</p>
  // Unknown means the device reports none: nothing to set.
  if (percent == null)
    return null
  return (
    <div className="mini-volume">
      <VolumeIcon />
      <input type="range" aria-label="볼륨" min={0} max={100} value={percent} disabled={disabled} onChange={e => void set(Number(e.target.value))} />
    </div>
  )
}
