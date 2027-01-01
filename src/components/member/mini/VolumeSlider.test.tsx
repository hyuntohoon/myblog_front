import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const setMode = vi.hoisted(() => vi.fn())
const refused = vi.fn()
vi.mock('@lib/playback/session', () => ({ playbackSession: { setMode } }))

const { default: VolumeSlider } = await import('./VolumeSlider')

afterEach(() => {
  cleanup()
  setMode.mockReset()
})

const slider = () => screen.getByLabelText('볼륨') as HTMLInputElement

describe('volume slider', () => {
  it('sends the chosen volume', () => {
    setMode.mockResolvedValue({ ok: true })
    render(<VolumeSlider percent={40} disabled={false} refused={false} onRefused={refused} />)
    fireEvent.change(slider(), { target: { value: '70' } })
    expect(setMode).toHaveBeenCalledWith({ kind: 'volume', percent: 70 })
  })

  it('reports a device that refuses, and then says so in its place', async () => {
    setMode.mockResolvedValue({ ok: false, reason: 'unsupported-on-device' })
    render(<VolumeSlider percent={40} disabled={false} refused={false} onRefused={refused} />)
    fireEvent.change(slider(), { target: { value: '70' } })
    await waitFor(() => expect(refused).toHaveBeenCalled())
    cleanup()
    render(<VolumeSlider percent={40} disabled={false} refused onRefused={refused} />)
    expect(screen.getByRole('status')).toBeTruthy()
    expect(screen.queryByRole('slider')).toBeNull()
  })

  it('is not there while the volume is unknown', () => {
    render(<VolumeSlider percent={null} disabled={false} refused={false} onRefused={refused} />)
    expect(screen.queryByRole('slider')).toBeNull()
  })
})
