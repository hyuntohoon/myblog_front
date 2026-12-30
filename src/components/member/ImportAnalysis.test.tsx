import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { getStreamTopTracks } from './analysis.api'
import { ImportAnalysis, ItemDetailSlideover } from './ImportAnalysis'

vi.mock('./analysis.api', async importOriginal => ({
  ...await importOriginal<typeof import('./analysis.api')>(),
  getStreamItem: vi.fn(() => new Promise(() => {})),
  getStreamTopTracks: vi.fn(),
  getStreamTopArtists: vi.fn(() => Promise.resolve({ items: [] })),
  getStreamTopAlbums: vi.fn(() => Promise.resolve({ items: [] })),
  getStreamGenreDistribution: vi.fn(() => Promise.resolve({ items: [] })),
  getStreamEraDistribution: vi.fn(() => Promise.resolve({ items: [] })),
  getStreamRetrospective: vi.fn(() => new Promise(() => {})),
  getStreamClock: vi.fn(() => new Promise(() => {})),
}))

describe('itemDetailSlideover', () => {
  it('renders and closes through the button, scrim, and Escape but not the slideover body', () => {
    const onClose = vi.fn()
    render(
      <ItemDetailSlideover
	target={{ type: 'track', id: 'track-1', label: '테스트 트랙' }}
	metric="count"
	period={{ kind: 'all' }}
	onClose={onClose}
      />,
    )
    const dialog = screen.getByRole('dialog', { name: '테스트 트랙 청취 상세' })

    fireEvent.click(dialog)
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.click(screen.getByLabelText('닫기'))
    fireEvent.click(screen.getByRole('presentation'))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(3)
  })
})

describe('importAnalysis load failure', () => {
  it('loads again from 다시 시도', async () => {
    vi.mocked(getStreamTopTracks)
      .mockRejectedValueOnce(new Error('HTTP 500'))
      .mockResolvedValue({ items: [], total_streams: 0, total_ms: 0 } as unknown as Awaited<ReturnType<typeof getStreamTopTracks>>)
    render(<ImportAnalysis chartStyle="bar" />)

    fireEvent.click(await screen.findByRole('button', { name: '다시 시도' }))
    expect(await screen.findByText('아직 들은 기록이 없어요.')).toBeInTheDocument()
  })
})
