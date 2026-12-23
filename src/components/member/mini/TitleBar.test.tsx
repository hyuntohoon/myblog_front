import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import TitleBar from './TitleBar'

const invoke = vi.fn(() => Promise.resolve())

describe('desktop title bar', () => {
  beforeEach(() => {
    invoke.mockClear()
    localStorage.clear()
    Object.assign(window, { __TAURI_INTERNALS__: { invoke } })
  })
  afterEach(() => {
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__
  })

  it('removes the native bar only once it is drawn, and pins by default', () => {
    render(<TitleBar />)
    expect(invoke).toHaveBeenCalledWith('plugin:window|set_decorations', { label: 'main', value: false })
    expect(invoke).toHaveBeenCalledWith('plugin:window|set_always_on_top', { label: 'main', value: true })
  })

  it('unpins, remembers it, and closes', async () => {
    render(<TitleBar />)
    fireEvent.click(screen.getByRole('button', { name: '항상 위' }))
    expect(invoke).toHaveBeenLastCalledWith('plugin:window|set_always_on_top', { label: 'main', value: false })
    expect(localStorage.getItem('mini:pin')).toBe('off')
    fireEvent.click(screen.getByRole('button', { name: '닫기' }))
    await waitFor(() => expect(invoke).toHaveBeenLastCalledWith('plugin:window|close', { label: 'main' }))
  })
})
