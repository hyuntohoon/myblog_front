// Sentence marks (FEAT-lyrics-sonnet-local Step 5): which lines the mini player
// lifts, joins and keeps in the two-row low window.
import { render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LyricsSegment } from '../lyrics/lyrics.api'
import { STYLE_KEY } from '../lyrics/LyricsLine'
import { sentenceSpans } from '../lyrics/sentenceSpans'
import { MiniLyrics } from './MiniPlayer'

const doc = vi.hoisted(() => ({ segs: [] as unknown[] }))
vi.mock('../lyrics/useLyricsDocument', () => ({
  useLyricsDocument: () => ({ phase: { k: 'ready' }, segs: doc.segs, showKo: false, setShowKo: () => {}, emptyText: '', reload: () => {} }),
}))

const line = (i: number, text: string, cont?: boolean): LyricsSegment => ({ i, text, start_ms: i * 10_000, cont })
// 0 alone, 1-3 one sentence, 4 alone.
const MARKED = [line(0, 'a'), line(1, 'b'), line(2, 'c', true), line(3, 'd', true), line(4, 'e')]

function rows(focus: number | null) {
  const view = render(
    <MiniLyrics trackId="t" positionMs={focus == null ? null : focus * 10_000 + 5_000} cover={null} zoom={1} onSeek={null} fontsOpen={false} onFonts={() => {}} />,
  )
  const lines = [...view.container.querySelectorAll('.lyv-line')]
  const having = (cls: string) => lines.flatMap((el, i) => el.classList.contains(cls) ? [i] : [])
  const grouped = view.container.querySelector('.mini-lyrics')!.hasAttribute('data-lyv-grouped')
  view.unmount()
  return { grouped, mate: having('is-mate'), join: having('join-next'), strip: having('in-strip') }
}

describe('sentenceSpans', () => {
  it('joins only a marked line that has a sung line before it', () => {
    const segs = [line(0, 'a', true), line(1, ''), line(2, 'b', true), line(3, 'c', true), line(4, '', true)]
    expect(sentenceSpans(segs)).toEqual([[0, 0], [1, 1], [2, 3], [2, 3], [4, 4]])
  })
})

describe('mini lyrics sentence marks', () => {
  beforeEach(() => {
    localStorage.clear()
    doc.segs = MARKED
  })

  it('lifts the rest of the sung sentence and joins its lines', () => {
    expect(rows(2)).toMatchObject({ grouped: true, mate: [1, 3], join: [1, 2] })
    expect(rows(4).mate).toEqual([])
  })

  it('pages the low window by pairs inside a sentence, so the first half stays', () => {
    expect(rows(1).strip).toEqual([1, 2])
    expect(rows(2).strip).toEqual([1, 2])
    expect(rows(3).strip).toEqual([3, 4])
    expect(rows(null).strip).toEqual([])
  })

  it('leaves a song without marks as it was', () => {
    doc.segs = MARKED.map(s => ({ ...s, cont: null }))
    expect(rows(2)).toEqual({ grouped: false, mate: [], join: [], strip: [2, 3] })
  })

  it('keeps the flat style colours until its group look is decided', () => {
    localStorage.setItem(STYLE_KEY, 'flat')
    expect(rows(2)).toMatchObject({ mate: [], join: [1, 2] })
  })
})
