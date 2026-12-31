// The lyrics screen has no 번역 button: it asks for a missing translation itself
// and says one short thing about it where the artist name sits.
import type { LyricsDocument } from './useLyricsDocument'
import { useEffect, useRef, useState } from 'react'

/** How long a note stays before the artist name comes back. */
export const TRANSLATION_NOTE_MS = 4000
export const TR_PREPARING = '번역 준비 중'
export const TR_NOT_DONE = '이번에는 번역하지 못했어요'

/**
 * @param doc the screen's lyrics document
 * @param trackId the track the screen is on
 * @param wanted the 번역 함께 보기 setting
 * @returns the note to show now, or null
 */
export function useAutoTranslate(doc: LyricsDocument, trackId: string, wanted: boolean): string | null {
  const { phase, translation, koreanDominant, n, canRequestTr, requesting, requestTr } = doc
  const ready = phase.k === 'ready' && phase.trackId === trackId && phase.data.availability === 'ok' && n > 0
  const status = translation?.status ?? null
  const asked = useRef<string | null>(null)
  const [failedFor, setFailedFor] = useState<string | null>(null)

  useEffect(() => {
    // Only the owner may queue one (the server's require_owner is the gate).
    if (!wanted || !ready || !canRequestTr || koreanDominant || requesting || asked.current === trackId)
      return
    // `failed` is not asked again: a refused song keeps failing, and a refused
    // re-request can hide an older translation.
    if (status !== null && status !== 'none' && status !== 'stale')
      return
    asked.current = trackId
    void requestTr().then((r) => {
      if (r === 'failed')
        setFailedFor(trackId)
    })
  }, [wanted, ready, canRequestTr, koreanDominant, requesting, status, trackId, requestTr])

  const text = !wanted || !ready || koreanDominant ?
    null :
    status === 'requested' ?
      TR_PREPARING :
      status === 'failed' || failedFor === trackId ? TR_NOT_DONE : null
  return useBriefly(text, TRANSLATION_NOTE_MS, trackId)
}

/**
 * `text` for `ms` each time it appears, then null. `ms` null keeps it. `scope`
 * makes the same words appear again for another track, and a new `mark` makes
 * them appear again for a new occurrence.
 */
export function useBriefly(text: string | null, ms: number | null, scope: string, mark?: unknown): string | null {
  const key = text && `${scope} ${text}`
  const [gone, setGone] = useState<{ key: string, mark: unknown } | null>(null)
  useEffect(() => {
    setGone(null)
    if (!key || ms == null)
      return
    const timer = window.setTimeout(() => setGone({ key, mark }), ms)
    return () => window.clearTimeout(timer)
  }, [key, ms, mark])
  return key && !(gone?.key === key && gone.mark === mark) ? text : null
}
