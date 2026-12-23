// The accent for "on" states, taken from the playing album's cover.
import { useEffect, useState } from 'react'

const BINS = 24
/** Share of the picture that must be colourful; below it the cover reads as grey. */
const MIN_SHARE = 0.03

function toHsl(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b) / 255
  const min = Math.min(r, g, b) / 255
  const l = (max + min) / 2
  const d = max - min
  if (d === 0)
    return [0, 0, l]
  const s = d / (1 - Math.abs(2 * l - 1))
  const [rn, gn, bn] = [r / 255, g / 255, b / 255]
  const sector = max === rn ? ((gn - bn) / d + 6) % 6 : max === gn ? (bn - rn) / d + 2 : (rn - gn) / d + 4
  return [sector * 60, s, l]
}

/** The strongest hue in RGBA pixels, lifted to read on a dark surface; null for a grey picture. */
export function accentFromPixels(pixels: Uint8ClampedArray): string | null {
  const bins = Array.from({ length: BINS }, () => ({ weight: 0, hue: 0, sat: 0 }))
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    const [h, s, l] = toHsl(pixels[i], pixels[i + 1], pixels[i + 2])
    if (s < 0.25 || l < 0.12 || l > 0.9)
      continue
    const bin = bins[Math.floor(h / (360 / BINS)) % BINS]
    bin.weight += s
    bin.hue += h * s
    bin.sat += s * s
  }
  const best = bins.reduce((a, b) => b.weight > a.weight ? b : a)
  if (best.weight < (pixels.length / 4) * MIN_SHARE)
    return null
  const sat = Math.min(0.85, Math.max(0.5, best.sat / best.weight))
  return `hsl(${Math.round(best.hue / best.weight)} ${Math.round(sat * 100)}% 70%)`
}

/** null while unknown, or when the image host does not let a page read its pixels. */
export function useCoverAccent(url: string | null): string | null {
  const [accent, setAccent] = useState<string | null>(null)
  useEffect(() => {
    setAccent(null)
    if (!url)
      return
    let live = true
    const image = new Image()
    image.crossOrigin = 'anonymous'
    image.onload = () => {
      try {
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 32
        const context = canvas.getContext('2d')
        if (!context)
          return
        context.drawImage(image, 0, 0, 32, 32)
        if (live)
          setAccent(accentFromPixels(context.getImageData(0, 0, 32, 32).data))
      }
      catch { /* a tainted canvas: keep the default accent */ }
    }
    image.src = url
    return () => {
      live = false
    }
  }, [url])
  return accent
}
