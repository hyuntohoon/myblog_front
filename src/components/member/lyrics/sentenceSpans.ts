import type { LyricsSegment } from './lyrics.api'

/**
 * For each line, the first and last index of the sentence it belongs to
 * (FEAT-lyrics-sonnet-local Step 5). `cont` joins a line to the one before it;
 * a mark on the first line or next to a gap joins nothing. Lines stay 1:1 with
 * their timestamps: this only says which of them to show together.
 */
export function sentenceSpans(segs: LyricsSegment[]): (readonly [number, number])[] {
  const spans: [number, number][] = []
  segs.forEach((s, i) => {
    const joins = s.cont === true && i > 0 && s.text !== '' && segs[i - 1].text !== ''
    const span: [number, number] = joins ? spans[i - 1] : [i, i]
    span[1] = i
    spans.push(span)
  })
  return spans
}
