import type { ReactNode } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { openLiveLyrics } from '@lib/entityEvents'
import PocketBuckit from './PocketBuckit'

const reopen = vi.hoisted(() => vi.fn())
vi.mock('@lib/auth', async importOriginal => ({
  ...await importOriginal<typeof import('@lib/auth')>(),
  isLoggedIn: () => true,
}))
vi.mock('./PocketBuckitProvider', () => ({
  PocketBuckitProvider: ({ children }: { children: ReactNode }) => children,
  usePocket: () => ({ open: false, setOpen: () => {} }),
}))
vi.mock('./PocketTray', () => ({ PocketTray: () => null }))
vi.mock('../playback/YouTubeSurfaces', () => ({ YouTubeSurfaces: () => null }))
vi.mock('../playback/GlobalPlaybackBar', () => ({ GlobalPlaybackBar: () => null }))
vi.mock('../playback/PlaybackPanel', () => ({ PlaybackPanel: () => null }))
vi.mock('../playback/playbackEntryActions', () => ({ openPlaybackLyrics: vi.fn(), reopenPlaybackLyrics: reopen }))
vi.mock('../lyrics/LyricsViewer', () => ({
  LyricsViewer: ({ onOpenFullLyrics }: { onOpenFullLyrics: (id: string, meta: object) => void }) =>
    <button type="button" onClick={() => onOpenFullLyrics('t1', {})}>viewer</button>,
}))
vi.mock('../lyrics/LyricsSheet', () => ({
  LyricsSheet: ({ onClose }: { onClose: () => void }) => <button type="button" onClick={onClose}>sheet</button>,
}))

function openViewer(): void {
  act(() => openLiveLyrics({ trackId: 't1' } as Parameters<typeof openLiveLyrics>[0]))
}
function navigate(): void {
  act(() => {
    document.dispatchEvent(new Event('astro:before-swap'))
    document.dispatchEvent(new Event('astro:after-swap'))
  })
}

describe('lyrics opened from the site-wide island close with the page', () => {
  beforeEach(() => reopen.mockClear())

  it('closes the viewer, and opens it again on the next page', () => {
    render(<PocketBuckit />)
    openViewer()
    expect(screen.getByText('viewer')).toBeTruthy()

    navigate()
    expect(screen.queryByText('viewer')).toBeNull()

    openViewer()
    expect(screen.getByText('viewer')).toBeTruthy()
  })

  it('closes the full-lyrics sheet without going back to the viewer', () => {
    render(<PocketBuckit />)
    openViewer()
    fireEvent.click(screen.getByText('viewer'))
    expect(screen.getByText('sheet')).toBeTruthy()

    navigate()

    expect(screen.queryByText('sheet')).toBeNull()
    expect(reopen).not.toHaveBeenCalled()
  })

  it('control: closing the sheet by hand still goes back to the viewer', () => {
    render(<PocketBuckit />)
    openViewer()
    fireEvent.click(screen.getByText('viewer'))
    fireEvent.click(screen.getByText('sheet'))
    expect(reopen).toHaveBeenCalledTimes(1)
  })
})
