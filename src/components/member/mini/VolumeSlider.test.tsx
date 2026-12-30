import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const setMode = vi.hoisted(() => vi.fn())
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
    render(<VolumeSlider percent={40} disabled={false} />)
    fireEvent.change(slider(), { target: { value: '70' } })
    expect(setMode).toHaveBeenCalledWith({ kind: 'volume', percent: 70 })
  })

  it('says so when the device refuses', async () => {
    setMode.mockResolvedValue({ ok: false, reason: 'unsupported-on-device' })
    render(<VolumeSlider percent={40} disabled={false} />)
    fireEvent.change(slider(), { target: { value: '70' } })
    expect(await screen.findByRole('status')).toBeTruthy()
  })

  it('is off while the volume is unknown', () => {
    render(<VolumeSlider percent={null} disabled={false} />)
    expect(slider().disabled).toBe(true)
  })
})
