import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { useLyricZoom, ZOOM_MAX, ZOOM_MIN } from './useLyricZoom'

function wheel(deltaY: number, ctrlKey = true) {
  const event = new WheelEvent('wheel', { deltaY, ctrlKey, cancelable: true })
  act(() => void window.dispatchEvent(event))
  return event
}

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('useLyricZoom', () => {
  it('grows and shrinks on ctrl + wheel, keeps the choice, and blocks page zoom', () => {
    const { result } = renderHook(() => useLyricZoom(true))
    expect(wheel(-100).defaultPrevented).toBe(true)
    expect(result.current).toBe(1.1)
    wheel(100)
    wheel(100)
    expect(result.current).toBe(0.9)
    expect(renderHook(() => useLyricZoom(true)).result.current).toBe(0.9)
  })

  it('stops at both ends', () => {
    const { result } = renderHook(() => useLyricZoom(true))
    for (let i = 0; i < 30; i++) wheel(-100)
    expect(result.current).toBe(ZOOM_MAX)
    for (let i = 0; i < 30; i++) wheel(100)
    expect(result.current).toBe(ZOOM_MIN)
  })

  it('leaves a plain wheel alone, and does nothing while the lyrics are closed', () => {
    const { result } = renderHook(() => useLyricZoom(true))
    expect(wheel(-100, false).defaultPrevented).toBe(false)
    expect(result.current).toBe(1)
    cleanup()
    const closed = renderHook(() => useLyricZoom(false))
    expect(wheel(-100).defaultPrevented).toBe(false)
    expect(closed.result.current).toBe(1)
  })
})
