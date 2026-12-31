// One lyric line and the viewer style choice, shared by the web viewer and the
// mini player. Looks live in styles/lyricLines.css.
import { memo } from 'react'

/**
 * One lyric line, memoized so a focus step re-renders only the ≤4 lines whose
 * emphasis tier changed instead of the whole list — the full-list commit was
 * the main-thread spike at the start of every auto-advance step on WebKit.
 * `register`/`onTap` are stable callbacks (refs inside), so shallow compare
 * only sees `cls`/`textKo` flips.
 */
export const LyricsLine = memo(({ i, text, textKo, cls, register, onTap }: {
  i: number
  text: string
  textKo: string | null
  cls: string
  register: (i: number, el: HTMLButtonElement | null) => void
  onTap: (i: number) => void
}) => (
  <button
	type="button"
	ref={(el) => {
      register(i, el)
    }}
	className={cls}
	onClick={() => onTap(i)}
  >
    {text === '' ?
      <span className="lyv-gap" aria-label="간주">· · ·</span> :
      (
        <>
          <span className="lyv-line-o">{text}</span>
          {textKo && <span className="lyv-line-ko">{textKo}</span>}
        </>
      )}
  </button>
))

/** localStorage key for the viewer style choice ('blur' | 'flat'). */
export const STYLE_KEY = 'lyv:style'
export type LyvStyle = 'blur' | 'flat'

export function readStoredStyle(): LyvStyle {
  try {
    return localStorage.getItem(STYLE_KEY) === 'flat' ? 'flat' : 'blur'
  }
  catch {
    return 'blur'
  }
}

/**
 * The lyrics screen's own reading of that choice: 또렷하게 unless 흐리게 was
 * picked. The mini player keeps `readStoredStyle`.
 */
export function readViewerStyle(): LyvStyle {
  try {
    return localStorage.getItem(STYLE_KEY) === 'blur' ? 'blur' : 'flat'
  }
  catch {
    return 'flat'
  }
}

/** localStorage key for the lyrics screen's 번역 함께 보기 setting (on unless 'off'). */
export const TRANSLATION_KEY = 'lyv:translation'

export function readShowTranslation(): boolean {
  try {
    return localStorage.getItem(TRANSLATION_KEY) !== 'off'
  }
  catch {
    return true
  }
}
