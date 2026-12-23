import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BROWSE_IDLE_MS, useBrowsePause } from './useBrowsePause'

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('browse pause', () => {
  it('holds until the hand has been still for the wait', () => {
    const { result } = renderHook(() => useBrowsePause())
    act(() => result.current.hold())
    act(() => void vi.advanceTimersByTime(BROWSE_IDLE_MS - 1))
    act(() => result.current.hold())
    act(() => void vi.advanceTimersByTime(BROWSE_IDLE_MS - 1))
    expect(result.current.browsing).toBe(true)
    act(() => void vi.advanceTimersByTime(1))
    expect(result.current.browsing).toBe(false)
  })

  it('ends at once when asked', () => {
    const { result } = renderHook(() => useBrowsePause())
    act(() => result.current.hold())
    act(() => result.current.resume())
    expect(result.current.browsing).toBe(false)
  })
})
