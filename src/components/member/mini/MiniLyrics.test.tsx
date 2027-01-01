// Sentence marks (FEAT-lyrics-sonnet-local Step 5): which lines the mini player
// lifts, joins and keeps in the two-row low window.
import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LyricsSegment } from '../lyrics/lyrics.api'
import { STYLE_KEY, TRANSLATION_KEY } from '../lyrics/LyricsLine'
import { sentenceSpans } from '../lyrics/sentenceSpans'
import { MiniLyrics } from './MiniLyrics'

const doc = vi.hoisted(() => ({ segs: [] as unknown[], translation: null as unknown, requestTr: vi.fn(() => Promise.resolve('ok')) }))
vi.mock('../lyrics/useLyricsDocument', () => ({
  useLyricsDocument: () => ({ phase: { k: 'ready', trackId: 't', data: { availability: 'ok' } }, segs: doc.segs, n: doc.segs.length, showKo: true, translation: doc.translation, koreanDominant: false, canRequestTr: true, requesting: false, requestTr: doc.requestTr, emptyText: '', reload: () => {} }),
}))

const line = (i: number, text: string, cont?: boolean): LyricsSegment => ({ i, text, start_ms: i * 10_000, cont })
// 0 alone, 1-3 one sentence, 4 alone.
const MARKED = [line(0, 'a'), line(1, 'b'), line(2, 'c', true), line(3, 'd', true), line(4, 'e')]

function rows(focus: number | null) {
  const view = render(
    <MiniLyrics trackId="t" positionMs={focus == null ? null : focus * 10_000 + 5_000} cover={null} zoom={1} onSeek={null} title="Song" artist="Artist" />,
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

  it('lifts them the same way in the blurred style', () => {
    localStorage.setItem(STYLE_KEY, 'blur')
    expect(rows(2)).toMatchObject({ mate: [1, 3], join: [1, 2] })
  })
})

describe('mini lyrics', () => {
  const show = (over: Partial<Parameters<typeof MiniLyrics>[0]> = {}) => render(
    <MiniLyrics trackId="t" positionMs={5_000} cover={null} zoom={1} onSeek={null} title="Song" artist="Artist" {...over} />,
  )
  beforeEach(() => {
    localStorage.clear()
    doc.segs = MARKED
    doc.translation = null
    doc.requestTr.mockClear()
  })

  it('has no buttons but the lines, and asks for a missing translation itself', () => {
    show()
    expect(screen.queryByRole('button', { name: '번역' })).toBeNull()
    expect(screen.queryByRole('button', { name: '글꼴' })).toBeNull()
    expect(doc.requestTr).toHaveBeenCalledTimes(1)
  })

  it('asks for nothing when the song has one, or when translations are off', () => {
    doc.translation = { status: 'done' }
    show().unmount()
    doc.translation = null
    localStorage.setItem(TRANSLATION_KEY, 'off')
    show()
    expect(doc.requestTr).not.toHaveBeenCalled()
  })

  it('shows the translation unless the setting turned it off', () => {
    doc.segs = [{ ...line(0, 'a'), text_ko: '가' }]
    show().unmount()
    expect(show().container.querySelector('.lyv-line-ko')?.textContent).toBe('가')
    localStorage.setItem(TRANSLATION_KEY, 'off')
    expect(show().container.querySelector('.lyv-line-ko')).toBeNull()
  })

  it('names the song in the low window when no line can be followed', () => {
    doc.segs = MARKED.map(s => ({ ...s, start_ms: null }))
    show({ strip: true })
    expect(screen.getByText('Song')).toBeTruthy()
    expect(screen.getByText(/박자에 맞춘 가사가 없어요/)).toBeTruthy()
  })

  it('does not name it while a line is sung', () => {
    show({ strip: true })
    expect(screen.queryByText('Song')).toBeNull()
  })
})
