import type { ReactNode } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openLiveLyrics } from '@lib/entityEvents'
import PocketBuckit from './PocketBuckit'

// Each surface is a stub that throws while its name is in `broken`.
const surfaces = vi.hoisted(() => ({ broken: new Set<string>(), stopYouTube: vi.fn() }))
const stub = vi.hoisted(() => (name: string) => {
  if (surfaces.broken.has(name))
    throw new Error(`${name} render error`)
  return `${name} ok`
})

vi.mock('@lib/auth', async importOriginal => ({
  ...await importOriginal<typeof import('@lib/auth')>(),
  isLoggedIn: () => true,
}))
vi.mock('@lib/playback/session', () => ({ playbackSession: { stopYouTube: surfaces.stopYouTube } }))
vi.mock('./PocketBuckitProvider', () => ({
  PocketBuckitProvider: ({ children }: { children: ReactNode }) => children,
  usePocket: () => ({ open: false, setOpen: () => {} }),
}))
vi.mock('./PocketTray', () => ({
  PocketTray: ({ onOpenPlaybackPanel }: { onOpenPlaybackPanel: () => void }) =>
    <button type="button" onClick={onOpenPlaybackPanel}>{stub('tray')}</button>,
}))
vi.mock('../playback/GlobalPlaybackBar', () => ({
  GlobalPlaybackBar: ({ onOpenPlaybackPanel }: { onOpenPlaybackPanel: () => void }) =>
    <button type="button" onClick={onOpenPlaybackPanel}>{stub('bar')}</button>,
}))
vi.mock('../playback/YouTubeSurfaces', () => ({ YouTubeSurfaces: () => <div>{stub('youtube')}</div> }))
vi.mock('../playback/PlaybackPanel', () => ({ PlaybackPanel: () => <div>{stub('panel')}</div> }))
vi.mock('../playback/playbackEntryActions', () => ({ openPlaybackLyrics: vi.fn() }))
vi.mock('../lyrics/LyricsViewer', () => ({ LyricsViewer: () => <div>{stub('lyrics')}</div> }))

const LINES: Record<string, string> = {
  bar: '재생 바를 표시하지 못했어요',
  tray: '버킷을 표시하지 못했어요',
  youtube: 'YouTube를 표시하지 못했어요',
  panel: '대기열을 표시하지 못했어요',
  lyrics: '가사를 표시하지 못했어요',
}
const SURFACES = Object.keys(LINES)

function openViewer(trackId = 't1'): void {
  act(() => openLiveLyrics({ trackId } as Parameters<typeof openLiveLyrics>[0]))
}

/** Every surface on screen: the panel and the viewer only exist once opened. */
function renderAll(): void {
  render(<PocketBuckit />)
  fireEvent.click(screen.getByText(surfaces.broken.has('bar') ? 'tray ok' : 'bar ok'))
  openViewer()
}

beforeEach(() => {
  surfaces.broken.clear()
  surfaces.stopYouTube.mockClear()
  // React reports every caught render error; that is the thing under test.
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe('one player surface failing leaves the others', () => {
  it.each(SURFACES)('%s: shows its own line, and comes back on retry', (failed) => {
    surfaces.broken.add(failed)
    renderAll()

    expect(screen.getByRole('alert').textContent).toContain(LINES[failed])
    for (const other of SURFACES.filter(name => name !== failed))
      expect(screen.getByText(`${other} ok`)).toBeTruthy()

    surfaces.broken.delete(failed)
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(screen.getByText(`${failed} ok`)).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each(['panel', 'lyrics'])('%s: the failed surface can still be closed', (failed) => {
    surfaces.broken.add(failed)
    renderAll()

    fireEvent.click(screen.getByRole('button', { name: '닫기' }))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('lyrics: another song starts over rather than keeping the failure', () => {
    surfaces.broken.add('lyrics')
    renderAll()

    surfaces.broken.delete('lyrics')
    openViewer('t2')
    expect(screen.getByText('lyrics ok')).toBeTruthy()
  })

  // The dock's frame is gone with the error, so the session must not go on
  // saying YouTube is playing.
  it('youtube: ends the YouTube playback when the dock fails', () => {
    surfaces.broken.add('youtube')
    renderAll()

    expect(surfaces.stopYouTube).toHaveBeenCalled()
  })
})
