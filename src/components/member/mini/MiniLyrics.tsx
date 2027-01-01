// The lyrics in the app window: the web viewer's document, settings and lines.
import { useCallback, useEffect, useRef, useState } from 'react'
import { LyricsLine, readViewerStyle } from '../lyrics/LyricsLine'
import { focusIndexForMs, leadMsForStyle } from '../lyrics/LyricsViewer'
import { useLyricFont } from '../lyrics/lyricFont'
import { sentenceSpans } from '../lyrics/sentenceSpans'
import { useAutoTranslate } from '../lyrics/useAutoTranslate'
import { useLyricsDocument } from '../lyrics/useLyricsDocument'
import { useBrowsePause } from './useBrowsePause'

export function MiniLyrics({ trackId, positionMs, cover, zoom, wantsKo, onSeek, strip = false, title, artist }: {
  trackId: string
  zoom: number
  /** The 번역 함께 보기 setting: off also asks for none. */
  wantsKo: boolean
  positionMs: number | null
  cover: string | null
  onSeek: ((ms: number) => void) | null
  /** The low window: only the sung line, or the song when no line can be told. */
  strip?: boolean
  title: string
  artist: string
}) {
  const doc = useLyricsDocument(trackId)
  const { phase, segs, emptyText, reload } = doc
  // The same settings, line component and typeface as the web viewer.
  const [style] = useState(readViewerStyle)
  const showKo = wantsKo && doc.showKo
  const note = useAutoTranslate(doc, trackId, wantsKo)
  const { face, loaded: fontLoaded } = useLyricFont('viewer')
  const synced = segs.some(s => s.start_ms != null)
  const focus = synced && positionMs != null ?
    focusIndexForMs(segs, positionMs + leadMsForStyle(style)) :
    -1
  const lines = useRef<(HTMLButtonElement | null)[]>([])
  const { browsing, hold, resume } = useBrowsePause()
  const register = useCallback((i: number, el: HTMLButtonElement | null) => {
    lines.current[i] = el
  }, [])
  const tap = useRef((_: number) => {})
  tap.current = (i) => {
    resume()
    const start = segs[i]?.start_ms
    if (start != null)
      onSeek?.(start)
  }
  const onTap = useCallback((i: number) => tap.current(i), [])
  useEffect(() => {
    if (!browsing)
      lines.current[focus]?.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
  }, [focus, showKo, zoom, browsing, face, fontLoaded, strip])
  // A sentence split over lines is lifted and spaced as one.
  const spans = sentenceSpans(segs)
  const grouped = spans.some(([from, to]) => to > from)
  // The low window has two rows: inside a sentence they page by pairs from its
  // first line, so the earlier half stays while the later one is sung.
  const held = focus < 0 ? -1 : focus - (focus - spans[focus][0]) % 2

  return (
    <div className="mini-lyrics" data-lyv-style={style} data-synced={synced || undefined} data-lyv-grouped={grouped || undefined} data-lyv-browse={browsing ? '' : undefined} style={{ '--lyric-face': face || undefined } as React.CSSProperties}>
      <div className={cover ? 'lyv-bg' : 'lyv-bg is-empty'} style={cover ? { backgroundImage: `url("${cover}")` } : undefined} aria-hidden="true" />
      <div className="lyv-bg-overlay" aria-hidden="true" />
      {phase.k === 'loading' && <div className="mini-lyrics-note">불러오는 중…</div>}
      {phase.k === 'error' && (
        <div className="mini-lyrics-note">
          가사를 불러오지 못했어요
          <button type="button" onClick={() => reload()}>다시 시도</button>
        </div>
      )}
      {phase.k === 'ready' && segs.length === 0 && <div className="mini-lyrics-note">{emptyText}</div>}
      {phase.k === 'ready' && segs.length > 0 && (
        <>
          {strip && held < 0 && (
            <div className="mini-untimed">
              <b>{title}</b>
              <span>{synced ? artist : [artist, '이 곡은 박자에 맞춘 가사가 없어요'].filter(Boolean).join(' · ')}</span>
            </div>
          )}
          <div
	className="mini-scroll"
	// Ctrl + wheel is the text size, not scrolling.
	onWheel={e => !e.ctrlKey && synced && hold()}
	onTouchMove={() => synced && hold()}
          >
            {segs.map((s, i) => {
              const [from, to] = spans[i]
              const mate = i !== focus && focus >= from && focus <= to
              const tier = !synced ? 'is-near' : i === focus ? 'is-focus' : mate ? 'is-mate' : Math.abs(i - focus) === 1 ? 'is-near' : 'is-far'
              const rel = !synced ? '' : i < focus ? ' is-past' : i > focus ? ' is-ahead' : ''
              const join = i < to ? ' join-next' : ''
              const row = held >= 0 && (i === held || i === held + 1) ? ' in-strip' : ''
              return (
                <LyricsLine
	key={s.i}
	i={i}
	text={s.text}
	textKo={showKo && s.text_ko && s.text_ko !== s.text ? s.text_ko : null}
	cls={`lyv-line ${tier}${rel}${join}${row}`}
	register={register}
	onTap={onTap}
                />
              )
            })}
          </div>
        </>
      )}
      {note && <p className="mini-say" role="status">{note}</p>}
    </div>
  )
}
