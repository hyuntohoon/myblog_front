// Which Spotify device plays. The list is re-read each time it opens.
import { useEffect, useRef, useState } from 'react'
import { playbackSession } from '@lib/playback/session'
import type { PlaybackDevice } from '@lib/spotifyPlayback'
import { setPreferredDevice } from '@lib/playback/remoteOnly'
import { DevicesIcon } from './icons'

interface Props {
  name: string | null
  devices: PlaybackDevice[] | null
  activeId: string | null
  playing: boolean
}

export default function DevicePicker({ name, devices, activeId, playing }: Props) {
  const [open, setOpen] = useState(false)
  const [error, setError] = useState('')

  const box = useRef<HTMLDivElement>(null)

  // The list floats over the player, so a press elsewhere or Escape closes it.
  useEffect(() => {
    if (!open)
      return
    const away = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !box.current?.contains(e.target as Node))
        setOpen(false)
    }
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', away)
    return () => {
      document.removeEventListener('pointerdown', away)
      document.removeEventListener('keydown', away)
    }
  }, [open])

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
      <button type="button" aria-expanded={open} aria-label="재생 기기 선택" onClick={() => void toggle()}>
        <DevicesIcon />
        <span>{name ?? '재생 기기'}</span>
        <span aria-hidden="true">{open ? '▾' : '▴'}</span>
      </button>
      {open && (
        <ul aria-label="재생 기기">
          {!listed && !error && <li>기기를 찾는 중…</li>}
          {listed?.length === 0 && <li>켜져 있는 Spotify 기기가 없어요</li>}
          {listed?.map(d => (
            <li key={d.id}>
              <button type="button" aria-pressed={d.id === activeId} onClick={() => void pick(d.id)}>
                <span>{d.name}</span>
                <small>{d.type}</small>
              </button>
            </li>
          ))}
          {error && <li role="alert">{error}</li>}
        </ul>
      )}
    </div>
  )
}
