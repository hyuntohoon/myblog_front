// Publishing a draft without 임시저장 first must send the album/artist links and the
// category too — without them the backend answers 400 or keeps no album link.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as api from '../../scripts/write/api'
import { loadDraftSlot, saveDraftSlot } from '../../scripts/write/draftStore'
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
vi.mock('./CommandPalette', () => ({
  default: ({ onPick }: { onPick: (a: unknown) => void }) => (
    <>
      <button type="button" onClick={() => onPick(work('album-1'))}>pick 1</button>
      <button type="button" onClick={() => onPick(work('album-2'))}>pick 2</button>
    </>
  ),
}))
vi.mock('./GenrePicker', () => ({ default: () => null }))

function work(id: string) {
  return { id, title: 'Album', cover_url: null, release_date: null, artists: [{ id: 'artist-1', name: '아티스트' }], tracks: [], kind: 'album' as const }
}

const LINKS = { album_ids: ['album-1'], artist_ids: ['artist-1'], category: '에세이' }

function seedDraft(dbPostId: string | null) {
  saveDraftSlot('album-1', {
    subject: {
      id: 'album-1',
      title: 'Album',
      cover_url: null,
      release_date: null,
      artists: [{ id: 'artist-1', name: '아티스트' }],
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

const title = () => screen.getByLabelText<HTMLTextAreaElement>('제목').value
const body = () => screen.getByLabelText<HTMLTextAreaElement>('본문').value
const typeTitle = (value: string) => fireEvent.change(screen.getByLabelText('제목'), { target: { value } })
const typeBody = (value: string) => fireEvent.change(screen.getByLabelText('본문'), { target: { value } })
const leave = () => act(() => void window.dispatchEvent(new Event('pagehide')))
async function save() {
  await act(async () => {
    fireEvent.click(screen.getAllByRole('button', { name: '임시저장' })[0])
  })
}
function pick(n: 1 | 2) {
  if (!screen.queryByText(`pick ${n}`))
    fireEvent.keyDown(document, { key: 'k', ctrlKey: true })
  fireEvent.click(screen.getByText(`pick ${n}`))
}
function post(over: object = {}) {
  return { id: 'post-1', title: '서버 제목', description: '', body_mdx: '서버 본문', posted_date: '2026-12-25', rating: 4, category: null, slug: 's', status: 'draft', album_ids: ['album-1'], artist_ids: ['artist-1'], tags: [], genre_ids: [], recommended_track_ids: [], subject_best_new: null, ...over }
}
async function openPost(over: object = {}) {
  window.history.replaceState(null, '', '/write/?id=post-1')
  vi.mocked(api.fetchPostById).mockResolvedValue(post(over))
  const view = render(<WriterApp />)
  await waitFor(() => expect(title()).toBe('서버 제목'))
  return view
}

describe('writerApp keeps what was typed', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/write/')
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
  })
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('offers unsaved text back after ?id= is reloaded', async () => {
    const view = await openPost()
    typeBody('새로 쓴 본문')
    leave()
    view.unmount()
    await openPost()
    expect(body()).toBe('서버 본문')
    fireEvent.click(screen.getByRole('button', { name: '불러오기' }))
    expect(body()).toBe('새로 쓴 본문')
  })

  it('offers nothing when a post was only looked at', async () => {
    const view = await openPost()
    leave()
    view.unmount()
    await openPost({ body_mdx: '다른 기기에서 고친 본문' })
    expect(screen.queryByRole('button', { name: '불러오기' })).toBeNull()
  })

  it('loads the stored draft of a work picked on a blank page', async () => {
    seedDraft(null)
    localStorage.removeItem('lowfreq-draft:__active__')
    render(<WriterApp />)
    expect(body()).toBe('')
    pick(1)
    expect(body()).toBe('본문')
    leave()
    expect(loadDraftSlot('album-1').body).toBe('본문')
  })

  it('offers the stored draft when something is typed already, and keeps both', async () => {
    seedDraft(null)
    localStorage.removeItem('lowfreq-draft:__active__')
    render(<WriterApp />)
    typeBody('방금 쓴 글')
    pick(1)
    expect(body()).toBe('방금 쓴 글')
    fireEvent.click(screen.getByRole('button', { name: '불러오기' }))
    expect(body()).toBe('본문')
    expect(loadDraftSlot(null).body).toBe('방금 쓴 글')
  })

  it('does not write a blank draft over a stored one after a reset', async () => {
    saveDraftSlot(null, { ...loadDraftSlot(null), body: '작품 없이 쓴 글' } as never)
    seedDraft(null)
    render(<WriterApp />)
    fireEvent.click(screen.getByRole('button', { name: '발행' }))
    fireEvent.click(screen.getByRole('button', { name: /비우기|지우기|새 글/ }))
    leave()
    expect(loadDraftSlot(null).body).toBe('작품 없이 쓴 글')
  })

  it('keeps text typed while the save was on its way as unsaved', async () => {
    seedDraft('post-1')
    let answer = (_: Response) => {}
    vi.mocked(api.updatePost).mockReturnValue(new Promise((resolve) => {
      answer = resolve
    }))
    render(<WriterApp />)
    fireEvent.click(screen.getAllByRole('button', { name: '임시저장' })[0])
    await waitFor(() => expect(api.updatePost).toHaveBeenCalled())
    typeBody('본문 더하기')
    pick(2)
    expect(body()).toBe('본문 더하기')
    await act(async () => answer(Response.json({ id: 'post-1', slug: 'draft' })))
    expect(loadDraftSlot('album-1')).toMatchObject({ body: '본문 더하기', unsaved: true, dbPostId: 'post-1' })
    expect(loadDraftSlot('album-2')).toEqual({})
  })

  it('takes the newer text another tab stored', () => {
    seedDraft(null)
    render(<WriterApp />)
    const newer = JSON.stringify({ ...loadDraftSlot('album-1'), body: '다른 탭에서 쓴 글' })
    localStorage.setItem('lowfreq-draft:album-1', newer)
    act(() => void window.dispatchEvent(new StorageEvent('storage', { key: 'lowfreq-draft:album-1', newValue: newer })))
    expect(body()).toBe('다른 탭에서 쓴 글')
  })
})

describe('writerApp writes to the right row', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/write/')
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
  })
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('does not adopt a draft with the same title about another album', async () => {
    seedDraft(null)
    vi.mocked(api.listDrafts).mockResolvedValue([{ id: 'other', title: '초안' }] as never)
    vi.mocked(api.fetchPostById).mockResolvedValue(post({ id: 'other', album_ids: ['album-9'] }))
    render(<WriterApp />)
    await save()
    expect(api.updatePost).not.toHaveBeenCalled()
    expect(api.savePost).toHaveBeenCalled()
  })

  it('adopts it when it is about the same album', async () => {
    seedDraft(null)
    vi.mocked(api.listDrafts).mockResolvedValue([{ id: 'mine', title: '초안' }] as never)
    vi.mocked(api.fetchPostById).mockResolvedValue(post({ id: 'mine' }))
    render(<WriterApp />)
    await save()
    expect(api.updatePost).toHaveBeenCalledWith('mine', expect.anything())
  })

  it('keeps the album link when the album could not be loaded', async () => {
    await openPost()
    await save()
    expect(api.updatePost).toHaveBeenCalledWith('post-1', expect.objectContaining({ album_ids: ['album-1'], artist_ids: ['artist-1'] }))
  })

  it('임시저장 leaves a published post published', async () => {
    await openPost({ status: 'published' })
    typeTitle('고친 제목')
    await save()
    expect(vi.mocked(api.updatePost).mock.calls[0][1]).not.toHaveProperty('status')
  })

  it('says a post could not be loaded, refuses to save, and loads it on retry', async () => {
    window.history.replaceState(null, '', '/write/?id=post-1')
    vi.mocked(api.fetchPostById).mockResolvedValueOnce(null).mockResolvedValueOnce(post())
    render(<WriterApp />)
    await screen.findByRole('alert')
    typeTitle('제목')
    await save()
    expect(api.savePost).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }))
    await waitFor(() => expect(title()).toBe('서버 제목'))
  })
})
