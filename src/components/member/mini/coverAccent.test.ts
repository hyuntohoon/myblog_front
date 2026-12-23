import { describe, expect, it } from 'vitest'
import { accentFromPixels } from './coverAccent'

function fill(...colours: [number, number, number][]) {
  return new Uint8ClampedArray(colours.flatMap(([r, g, b]) => [r, g, b, 255]))
}

describe('cover accent', () => {
  it('takes the strongest hue, not the dark background', () => {
    expect(accentFromPixels(fill([10, 10, 10], [10, 10, 10], [200, 30, 30], [200, 30, 30], [30, 30, 200]))).toBe('hsl(0 74% 70%)')
  })

  it('gives no accent for a black-and-white cover', () => {
    expect(accentFromPixels(fill([0, 0, 0], [128, 128, 128], [255, 255, 255]))).toBeNull()
  })
})
