import type { ReactNode } from 'react'
import { act, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { openLiveLyrics } from '@lib/entityEvents'
import PocketBuckit from './PocketBuckit'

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
vi.mock('../playback/playbackEntryActions', () => ({ openPlaybackLyrics: vi.fn() }))
vi.mock('../lyrics/LyricsViewer', () => ({
  LyricsViewer: () => <div>viewer</div>,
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
  it('closes the viewer, and opens it again on the next page', () => {
    render(<PocketBuckit />)
    openViewer()
    expect(screen.getByText('viewer')).toBeTruthy()

    navigate()
    expect(screen.queryByText('viewer')).toBeNull()

    openViewer()
    expect(screen.getByText('viewer')).toBeTruthy()
  })
})
