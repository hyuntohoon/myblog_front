import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import MiniPlayer, { readStoredLyrics } from './MiniPlayer'
import { shapeFor } from './useShape'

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

  it('says nothing is playing, and keeps lyrics off until asked', () => {
    auth.loggedIn = true
    render(<MiniPlayer />)
    expect(screen.getByText('재생 중인 곡이 없어요')).toBeTruthy()
    expect(readStoredLyrics()).toBe(false)
    localStorage.setItem('mini:lyrics', 'on')
    expect(readStoredLyrics()).toBe(true)
  })

  it('lets the window height pick the shape', () => {
    expect(shapeFor(640, false)).toBe('stage')
    expect(shapeFor(640, true)).toBe('stage')
    expect(shapeFor(150, false)).toBe('row')
    expect(shapeFor(150, true)).toBe('strip')
  })
})
