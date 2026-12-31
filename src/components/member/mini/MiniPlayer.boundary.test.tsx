import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import MiniPlayer from './MiniPlayer'

const broken = vi.hoisted(() => ({ on: false }))
vi.mock('@lib/auth', async importOriginal => ({
  ...await importOriginal<typeof import('@lib/auth')>(),
  isLoggedIn: () => true,
}))
vi.mock('./useShape', async importOriginal => ({
  ...await importOriginal<typeof import('./useShape')>(),
  useShape: () => {
    if (broken.on)
      throw new Error('mini render error')
    return 'stage'
  },
}))

beforeEach(() => {
  broken.on = true
  localStorage.clear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__
})

describe('mini player render error', () => {
  it('leaves a line and a retry instead of an empty window', () => {
    render(<MiniPlayer />)
    expect(screen.getByRole('alert').textContent).toContain('플레이어를 표시하지 못했어요')

    broken.on = false
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(screen.getByText('재생 중인 곡이 없어요')).toBeTruthy()
  })

  // The desktop window has no native title bar: without ours it cannot be closed.
  it('keeps the title bar in the desktop window', () => {
    Object.assign(window, { __TAURI_INTERNALS__: { invoke: vi.fn(() => Promise.resolve()) } })
    render(<MiniPlayer />)

    expect(screen.getByRole('alert')).toBeTruthy()
    expect(screen.getByRole('button', { name: '닫기' })).toBeTruthy()
  })
})
