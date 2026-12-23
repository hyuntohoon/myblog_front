import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import MiniPlayer, { readStoredMode } from './MiniPlayer'

const auth = vi.hoisted(() => ({ loggedIn: false, goLogin: vi.fn() }))
vi.mock('@lib/auth', async importOriginal => ({
  ...await importOriginal<typeof import('@lib/auth')>(),
  isLoggedIn: () => auth.loggedIn,
  goLogin: auth.goLogin,
}))

describe('mini player', () => {
  beforeEach(() => {
    auth.loggedIn = false
    localStorage.clear()
  })

  it('offers only the login button to a signed-out window', () => {
    render(<MiniPlayer />)
    expect(screen.queryByRole('navigation')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '로그인' }))
    expect(auth.goLogin).toHaveBeenCalled()
  })

  it('says nothing is playing, and remembers the chosen shape', () => {
    auth.loggedIn = true
    render(<MiniPlayer />)
    expect(screen.getByText('재생 중인 곡이 없어요')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '아주 작게' }))
    expect(readStoredMode()).toBe('tiny')
  })

  it('falls back to the lyric shape on an unknown stored value', () => {
    localStorage.setItem('mini:mode', 'nope')
    expect(readStoredMode()).toBe('full')
  })
})
