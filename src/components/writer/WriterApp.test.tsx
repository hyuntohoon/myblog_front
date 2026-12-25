// Publishing a draft without 임시저장 first must send the album/artist links and the
// category too — without them the backend answers 400 or keeps no album link.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as api from '../../scripts/write/api'
import { saveDraftSlot } from '../../scripts/write/draftStore'
import WriterApp from './WriterApp'

vi.mock('../../scripts/write/api', () => ({
  fetchPostById: vi.fn(),
  listDrafts: vi.fn(),
  publishToGit: vi.fn(),
  readErrorDetail: vi.fn(),
  savePost: vi.fn(),
  updatePost: vi.fn(),
}))
vi.mock('../../scripts/write/artistApi', () => ({ fetchArtistHero: vi.fn() }))
vi.mock('../member/ResearchNote', () => ({ default: () => null }))
vi.mock('./ResearchDoc', () => ({ default: () => null }))
vi.mock('./CommandPalette', () => ({ default: () => null }))
vi.mock('./GenrePicker', () => ({ default: () => null }))

const LINKS = { album_ids: ['album-1'], artist_ids: ['artist-1'], category: '에세이' }

function seedDraft(dbPostId: string | null) {
  saveDraftSlot('album-1', {
    subject: {
      id: 'album-1',
      title: 'Album',
      cover_url: null,
      release_date: null,
      artists: [{ id: 'artist-1', name: 'Artist' }],
      tracks: [],
      kind: 'album',
    },
    score: 4,
    headline: '초안',
    dek: '',
    body: '본문',
    section: LINKS.category,
    publishDate: '2026-12-25',
    recommendedTrackIds: ['track-1'],
    lastSaved: '10:00',
    dbPostId,
  })
}

async function publish() {
  render(<WriterApp />)
  fireEvent.click(screen.getByRole('button', { name: '발행' }))
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '발행 →' }))
  })
}

beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia
  vi.mocked(api.listDrafts).mockResolvedValue([])
  vi.mocked(api.savePost).mockImplementation(async () => Response.json({ id: 'post-1', slug: 'draft' }))
  vi.mocked(api.updatePost).mockImplementation(async () => Response.json({ id: 'post-1', slug: 'draft' }))
  // A failed Git publish stops before the redirect timer.
  vi.mocked(api.publishToGit).mockImplementation(async () => new Response(null, { status: 500 }))
})

describe('writerApp publish payload', () => {
  it('publishing an existing draft directly sends its links and category', async () => {
    seedDraft('post-1')
    await publish()
    await waitFor(() => expect(api.updatePost).toHaveBeenCalledWith('post-1', expect.objectContaining({ status: 'published', ...LINKS })))
  })

  it('publishing a new post sends its links and category', async () => {
    seedDraft(null)
    await publish()
    await waitFor(() => expect(api.savePost).toHaveBeenCalledWith(expect.objectContaining({ status: 'published', ...LINKS })))
  })

  it('임시저장 sends the same three fields', async () => {
    seedDraft('post-1')
    render(<WriterApp />)
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: '임시저장' })[0])
    })
    await waitFor(() => expect(api.updatePost).toHaveBeenCalledWith('post-1', expect.objectContaining({ status: 'draft', ...LINKS })))
  })
})
