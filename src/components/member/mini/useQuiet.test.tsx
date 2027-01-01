import { act, fireEvent, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QUIET_AFTER_MS, useQuiet } from './useQuiet'

describe('quiet player', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    vi.useRealTimers()
    document.body.innerHTML = ''
  })
  const wait = () => act(() => void vi.advanceTimersByTime(QUIET_AFTER_MS))

  it('goes quiet after a rest and wakes on movement', () => {
    const { result } = renderHook(() => useQuiet(true))
    wait()
    expect(result.current).toBe(true)
    act(() => void fireEvent.pointerMove(document))
    expect(result.current).toBe(false)
  })

  it.each([
    ['list', '<button aria-expanded="true"></button>'],
    ['panel', '<div role="dialog"></div>'],
  ])('stays awake while a %s is open, and when inactive', (_, html) => {
    document.body.innerHTML = html
    const open = renderHook(() => useQuiet(true))
    const off = renderHook(() => useQuiet(false))
    wait()
    expect(open.result.current).toBe(false)
    expect(off.result.current).toBe(false)
  })
})
