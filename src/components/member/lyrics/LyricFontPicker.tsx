// The lyric typeface choice, shown by the viewer's ⚙ menu, the lyrics sheet and the
// mini player. Every button is drawn in the font it names.
import type { LyricScript } from './lyricFont'
import { useEffect } from 'react'
import { EN_FONTS, KO_FONTS, loadLyricFonts, pickLyricFont, useLyricFont } from './lyricFont'
import '@styles/lyricFontPicker.css'

const GROUPS = [
	{ script: 'en' as LyricScript, title: '영어 글꼴', fonts: EN_FONTS },
	{ script: 'ko' as LyricScript, title: '한글 글꼴', fonts: KO_FONTS },
]

export function LyricFontPicker() {
	const current = useLyricFont('viewer')
	useEffect(() => loadLyricFonts([...EN_FONTS, ...KO_FONTS]), [])

	return (
		<div className="lyf">
			{GROUPS.map(({ script, title, fonts }) => (
				<div key={script} role="group" aria-label={title}>
					<span className="lyf-title">{title}</span>
					<div className="lyf-grid">
						{fonts.map(f => (
							<button
								key={f.family}
								type="button"
								className={current[script] === f.family ? 'lyf-font is-on' : 'lyf-font'}
								aria-pressed={current[script] === f.family}
								onClick={() => pickLyricFont({ [script]: f.family })}
							>
								<span
									className={f.note === '손글씨' ? 'lyf-name is-hand' : 'lyf-name'}
									style={f.family ? { fontFamily: `"${f.family}", sans-serif` } : undefined}
								>
									{f.label}
								</span>
								<small>{f.note}</small>
							</button>
						))}
					</div>
				</div>
			))}
			<button type="button" className="lyf-reset" disabled={!current.en && !current.ko} onClick={() => pickLyricFont({ en: '', ko: '' })}>둘 다 기본으로</button>
		</div>
	)
}
