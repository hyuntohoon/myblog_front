// Which Spotify device plays, and how loud: one button. The list is re-read each
// time it opens.
import { useRef, useState } from 'react'
import { playbackSession } from '@lib/playback/session'
import type { PlaybackDevice } from '@lib/spotifyPlayback'
import { setPreferredDevice } from '@lib/playback/remoteOnly'
import { useDismissable } from '@lib/useDismissable'
import { DevicesIcon } from './icons'
import { dropMouseFocus, usePressAway } from './usePressAway'
import VolumeSlider from './VolumeSlider'

interface Props {
  name: string | null
  devices: PlaybackDevice[] | null
  activeId: string | null
  playing: boolean
  volume: number | null
  volumeDisabled: boolean
}

export default function DevicePicker({ name, devices, activeId, playing, volume, volumeDisabled }: Props) {
  const [open, setOpen] = useState(false)
  const [error, setError] = useState('')

  /** The device that refused a volume; another one may take it. */
  const [refusedBy, setRefusedBy] = useState<string | null>(null)
  const device = activeId ?? name ?? ''

  const box = useRef<HTMLDivElement>(null)
  const close = () => setOpen(false)
  useDismissable(open, close, box, { trapFocus: false, autoFocus: false })
  usePressAway(open, close, box)

  const toggle = async () => {
    setOpen(!open)
    setError('')
    if (open)
      return
    const result = await playbackSession.refreshDevices()
    if (!result.ok)
      setError('기기 목록을 가져오지 못했어요')
  }
  const pick = async (id: string) => {
    setError('')
    // Paused stays paused: choosing where must not start the music.
    const result = await playbackSession.transferTo(id, { keepPaused: !playing })
    // 'forwarded': the tab that owns playback has it, and says so if it fails.
    if (!result.ok && result.reason !== 'forwarded') {
      setError('기기를 바꾸지 못했어요')
      return
    }
    setPreferredDevice(id)
    setOpen(false)
  }
  const listed = devices?.filter(d => !d.isInPage)

  return (
    <div className="mini-device" ref={box}>
      <button
	type="button"
	className="mini-ic"
	aria-expanded={open}
	aria-label="기기와 음량"
	title={name ?? '기기와 음량'}
	onClick={(e) => {
        dropMouseFocus(e)
        void toggle()
      }}
      >
        <DevicesIcon />
      </button>
      {open && (
        <div className="mini-pop">
        <VolumeSlider percent={volume} disabled={volumeDisabled} refused={refusedBy === device} onRefused={() => setRefusedBy(device)} />
        <ul aria-label="재생 기기">
          {!listed && !error && <li>기기를 찾는 중…</li>}
          {listed?.length === 0 && <li>켜져 있는 Spotify 기기가 없어요</li>}
          {listed?.map(d => (
            <li key={d.id}>
              <button type="button" aria-pressed={d.id === activeId} onClick={() => void pick(d.id)}>
                {d.name}
              </button>
            </li>
          ))}
          {error && <li role="alert">{error}</li>}
        </ul>
        </div>
      )}
    </div>
  )
}
