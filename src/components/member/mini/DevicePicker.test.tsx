import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { preferredDevice } from '@lib/playback/remoteOnly'
import DevicePicker from './DevicePicker'

const session = vi.hoisted(() => ({ refreshDevices: vi.fn(), transferTo: vi.fn() }))
vi.mock('@lib/playback/session', () => ({ playbackSession: session }))

const devices = [{ id: 'speaker', name: 'Speaker', type: 'Speaker', isActive: false, isInPage: false }]

describe('mini device picker', () => {
  beforeEach(() => {
    localStorage.clear()
    session.refreshDevices.mockResolvedValue({ ok: true, devices })
  })

  const pick = () => {
    render(<DevicePicker name="Phone" devices={devices} activeId={null} playing={false} volume={40} volumeDisabled={false} />)
    fireEvent.click(screen.getByRole('button', { name: '기기와 음량' }))
    expect(screen.getByLabelText('볼륨')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Speaker/ }))
  }

  it('treats a switch handed to another tab as sent', async () => {
    session.transferTo.mockResolvedValue({ ok: false, reason: 'forwarded' })
    pick()
    await waitFor(() => expect(screen.queryByRole('list')).toBeNull())
    expect(session.transferTo).toHaveBeenCalledWith('speaker', { keepPaused: true })
    expect(preferredDevice()).toBe('speaker')
  })

  it('still says a real failure', async () => {
    session.transferTo.mockResolvedValue({ ok: false, reason: 'transient' })
    pick()
    expect((await screen.findByRole('alert')).textContent).toBe('기기를 바꾸지 못했어요')
    expect(preferredDevice()).toBeNull()
  })
})
