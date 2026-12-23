import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useRoomyWindow } from './useRoomyWindow'

const invoke = vi.fn(() => Promise.resolve())
const place = (width: number, height: number, screenY = 0) => Object.assign(window, { innerWidth: width, innerHeight: height, screenX: 10, screenY })
const sized = (width: number, height: number) => ['plugin:window|set_size', { label: 'main', value: { Logical: { width, height } } }]
const moved = (x: number, y: number) => ['plugin:window|set_position', { label: 'main', value: { Logical: { x, y } } }]

describe('room for a list', () => {
  beforeEach(() => {
    invoke.mockClear()
    localStorage.clear()
    Object.assign(window, { __TAURI_INTERNALS__: { invoke } })
    Object.defineProperty(window.screen, 'availHeight', { configurable: true, value: 1000 })
    place(340, 120)
  })
  afterEach(() => {
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__
  })

  it('grows a short window and gives the old size back', async () => {
    const hook = renderHook(({ open }) => useRoomyWindow(open), { initialProps: { open: true } })
    await waitFor(() => expect(invoke.mock.calls).toEqual([sized(360, 560)]))
    place(360, 560)
    hook.rerender({ open: false })
    await waitFor(() => expect(invoke.mock.calls.slice(1)).toEqual([sized(340, 120), moved(10, 0)]))
  })

  it('moves a window near the bottom up before growing it', async () => {
    place(340, 120, 870)
    renderHook(() => useRoomyWindow(true))
    await waitFor(() => expect(invoke.mock.calls).toEqual([moved(10, 440), sized(360, 560)]))
  })

  it('leaves a size the member chose meanwhile', () => {
    const hook = renderHook(({ open }) => useRoomyWindow(open), { initialProps: { open: true } })
    place(500, 700)
    hook.rerender({ open: false })
    expect(invoke.mock.calls.length).toBeLessThanOrEqual(1)
  })

  it('shrinks back on the next run after a close while grown', async () => {
    localStorage.setItem('mini:grown', JSON.stringify({ width: 340, height: 120, x: 5, y: 6, grown: { width: 360, height: 560 } }))
    place(360, 560)
    renderHook(() => useRoomyWindow(false))
    await waitFor(() => expect(invoke.mock.calls).toEqual([sized(340, 120), moved(5, 6)]))
  })
})
