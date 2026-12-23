import type { BoardAlbum } from '@lib/buckets'
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import AlbumTracks from './AlbumTracks'

vi.mock('@lib/albumDetail', () => ({
  fetchAlbumDetail: () => Promise.resolve({
    tracks: [
      { id: 'a', title: 'One', track_no: 1, duration_sec: 61, spotify_id: 's1' },
      { id: 'b', title: 'Two', track_no: 2, duration_sec: 62, spotify_id: null },
      { id: 'c', title: 'Three', track_no: 3, duration_sec: 63, spotify_id: 's3' },
    ],
  }),
}))

const album = { albumId: 'x', title: 'Bad', artist: 'MJ', cover: null } as BoardAlbum

describe('opened album', () => {
  it('plays nothing by itself, then plays the ticked songs in album order', async () => {
    const onPlay = vi.fn()
    render(<AlbumTracks album={album} disabled={false} onBack={() => {}} onPlay={onPlay} />)
    expect(onPlay).not.toHaveBeenCalled()
    const picked = screen.getByRole('button', { name: '선택 재생' }) as HTMLButtonElement
    expect(picked.disabled).toBe(true)
    fireEvent.click(await screen.findByRole('checkbox', { name: /Three/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: /One/ }))
    expect((screen.getByRole('checkbox', { name: /Two/ }) as HTMLInputElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /선택 재생/ }))
    expect(onPlay).toHaveBeenCalledWith({ kind: 'tracks', trackIds: ['a', 'c'], title: 'Bad' }, 'Bad 2곡')
  })
})
