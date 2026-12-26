// FIX-user-flow-state-consistency leg 4 — track this artist, from the page
// where the reader decided they cared.
//
// The Release Radar could only be filled from inside /releases: preview a
// bucket, or import Spotify follows. Neither of those is where the decision
// happens. This is the missing seam between the two completed features, built
// entirely on the tracked-artists contract that already exists.
//
// Signed-out readers still see the control — hiding it hides the feature from
// exactly the people who have not found it yet — but it opens the same
// login-intent sheet as ＋ and 평가, and returns here after login.
import { useEffect, useState } from 'react'
import { LoginIntentSheet } from '@components/auth/LoginIntentSheet'
import { goLogin, isLoggedIn } from '@lib/auth'
import { listTrackedArtists, trackArtist, untrackArtist } from '@lib/trackedArtists'

type State = 'anon' | 'loading' | 'off' | 'on' | 'unknown'

export default function TrackArtistButton({ artistId, name }: { artistId: string, name: string }) {
	const [state, setState] = useState<State>(() => (isLoggedIn() ? 'loading' : 'anon'))
	const [busy, setBusy] = useState(false)
	const [note, setNote] = useState('')
	const [loginOpen, setLoginOpen] = useState(false)

	useEffect(() => {
		if (!isLoggedIn())
			return
		const ac = new AbortController()
		let alive = true
		listTrackedArtists(ac.signal).then((rows) => {
			if (!alive)
				return
			// A failed read is its own state: claiming "off" would invite a POST
			// the reader did not need, and claiming "on" would be a lie.
			setState(rows === null ? 'unknown' : rows.some(r => r.artist_id === artistId) ? 'on' : 'off')
		})
		return () => {
			alive = false
			ac.abort()
		}
	}, [artistId])

	if (state === 'anon') {
		return (
			<>
				<button type="button" className="art-track mono" onClick={() => setLoginOpen(true)}>
					새 발매 모아 보기
				</button>
				<LoginIntentSheet
					open={loginOpen}
					heading="로그인하고 새 발매 모아 보기"
					onChoose={idp => void goLogin(false, idp)}
					onClose={() => setLoginOpen(false)}
				>
					회원 기능이에요. 로그인하면 이 페이지로 돌아와요.
				</LoginIntentSheet>
			</>
		)
	}

	async function toggle() {
		if (busy || state === 'loading')
			return
		setBusy(true)
		setNote('')
		try {
			if (state === 'on') {
				const ok = await untrackArtist(artistId)
				setState(ok ? 'off' : 'on')
				setNote(ok ? '모아 보기를 껐어요.' : '끄지 못했어요. 잠시 후 다시 시도해 주세요.')
				return
			}
			const res = await trackArtist(artistId)
			if (res.ok) {
				setState('on')
				setNote(res.alreadyTracked ? '이미 모아 보는 중이에요.' : '새 발매가 나오면 발매 레이더에 모아요.')
				return
			}
			setNote(res.reason === 'limit' ?
				'오늘은 더 추가할 수 없어요. 내일 다시 시도해 주세요.' :
				'추가하지 못했어요. 잠시 후 다시 시도해 주세요.')
		}
		finally {
			setBusy(false)
		}
	}

	const label =
		state === 'loading' ?
			'…' :
			busy ?
				'처리 중…' :
				state === 'on' ?
					'모아 보는 중 ✓' :
					'새 발매 모아 보기'

	return (
		<span className="art-track-wrap">
			<button
				type="button"
				className={`art-track mono${state === 'on' ? ' is-on' : ''}`}
				onClick={() => void toggle()}
				disabled={busy || state === 'loading'}
				aria-pressed={state === 'on'}
				title={`${name}의 새 발매 모아 보기${state === 'on' ? ' 끄기' : ''}`}
			>
				{label}
			</button>
			{note && <span className="art-track-note mono" role="status">{note}</span>}
			{state === 'unknown' && !note && (
				<span className="art-track-note mono" role="status">모아 보는 중인지 확인하지 못했어요.</span>
			)}
		</span>
	)
}
