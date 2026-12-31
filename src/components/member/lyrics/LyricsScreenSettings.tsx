// The lyrics screen's display settings, as one card on /settings. The screen
// itself has no controls for these (owner, 2026-12-31). Stored per browser.
import type { LyricFont, LyricScript } from './lyricFont'
import type { LyvStyle } from './LyricsLine'
import { useEffect, useState } from 'react'
import { EN_FONTS, KO_FONTS, loadLyricFonts, pickLyricFont, useLyricFont } from './lyricFont'
import { readShowTranslation, readViewerStyle, STYLE_KEY, TRANSLATION_KEY } from './LyricsLine'
import '@styles/lyricsSettings.css'

const STYLES: { value: LyvStyle, label: string }[] = [
  { value: 'flat', label: '또렷하게' },
  { value: 'blur', label: '흐리게' },
]

/** `suggestion` is the one font offered beside 기본 until another is chosen. */
const SCRIPTS: { script: LyricScript, title: string, fonts: LyricFont[], suggestion: string }[] = [
  { script: 'en', title: '영어 글꼴', fonts: EN_FONTS, suggestion: 'Newsreader' },
  { script: 'ko', title: '한글 글꼴', fonts: KO_FONTS, suggestion: 'Gowun Batang' },
]

function store(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  }
  catch { /* private mode: the choice lasts for this page only */ }
}

function FontChoice({ title, fonts, suggestion, chosen, onPick }: {
  title: string
  fonts: LyricFont[]
  suggestion: string
  chosen: string
  onPick: (family: string) => void
}) {
  const [all, setAll] = useState(false)
  const beside = chosen || suggestion
  const shown = fonts.filter(f => f.family === '' || f.family === beside)
  const rest = fonts.filter(f => !shown.includes(f))
  const list = all ? [...shown, ...rest] : shown
  // Only the names on screen fetch their font.
  const names = list.map(f => f.family).join('|')
  useEffect(() => loadLyricFonts(fonts.filter(f => names.split('|').includes(f.family))), [fonts, names])

  return (
    <div className="lys-set-field" role="group" aria-label={title}>
      <span className="lys-set-label">{title}</span>
      <div className="lys-set-fonts">
        {list.map(f => (
          <button
	key={f.family}
	type="button"
	className="lys-set-opt"
	aria-pressed={chosen === f.family}
	style={f.family ? { fontFamily: `"${f.family}", sans-serif` } : undefined}
	onClick={() => onPick(f.family)}
          >
            {f.label}
          </button>
        ))}
        <button type="button" className="lys-set-opt" aria-expanded={all} onClick={() => setAll(v => !v)}>
          {all ? '접기' : '모두 보기'}
        </button>
      </div>
    </div>
  )
}

export function LyricsScreenSettings() {
  const [style, setStyle] = useState(readViewerStyle)
  const [translation, setTranslation] = useState(readShowTranslation)
  const fonts = useLyricFont('viewer')

  return (
    <section className="panel lys-set">
      <h2 className="serif lys-set-title">가사 화면</h2>

      <div className="lys-set-field" role="group" aria-label="배경">
        <span className="lys-set-label">배경</span>
        <div className="lys-set-styles">
          {STYLES.map(s => (
            <button
	key={s.value}
	type="button"
	className="lys-set-style"
	aria-pressed={style === s.value}
	onClick={() => {
                setStyle(s.value)
                store(STYLE_KEY, s.value)
              }}
            >
              <span className={`lys-set-preview is-${s.value}`} aria-hidden="true">
                <span>저녁을 접어</span>
                <span>창문을 세다가</span>
              </span>
              <span className="lys-set-style-name">{s.label}</span>
            </button>
          ))}
        </div>
      </div>

      {SCRIPTS.map(s => (
        <FontChoice
	key={s.script}
	title={s.title}
	fonts={s.fonts}
	suggestion={s.suggestion}
	chosen={fonts[s.script]}
	onPick={family => pickLyricFont({ [s.script]: family })}
        />
      ))}

      <label className="lys-set-switch">
        <span>
          <span className="lys-set-label">번역 함께 보기</span>
          <span className="lys-set-hint">외국어 가사 아래에 한국어 번역을 보여 줘요.</span>
        </span>
        <input
	type="checkbox"
	checked={translation}
	aria-label="번역 함께 보기"
	onChange={(e) => {
            setTranslation(e.target.checked)
            store(TRANSLATION_KEY, e.target.checked ? 'on' : 'off')
          }}
        />
      </label>
    </section>
  )
}
