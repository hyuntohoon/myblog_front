// A title that already credits its guests must not get a second "feat." line.
import { render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { AlbumDetailView } from './AlbumDetailView'

const track = (id: string, title: string, feat: string[]) => ({ id, title, track_no: 1, duration_sec: 100, spotify_id: null, feat_artist_names: feat })
const FIXTURE = {
	album: { id: 'album-1', title: 'K-FLIP+', release_date: '2025-01-01', cover_url: null, album_type: 'album', label: null },
	artists: [],
	tracks: [track('t1', 'KC2 (Feat. JMIN)', ['JMIN']), track('t2', 'Left Feet', ['ZICO'])],
}

vi.mock('@lib/albumDetail', () => ({
	getCachedAlbumDetail: () => FIXTURE,
	fetchAlbumDetail: () => Promise.resolve(FIXTURE),
}))
vi.mock('./AlbumRatingBlock', () => ({ default: () => null }))

it('prints guests once: in the title, or as a suffix when the title has none', async () => {
	render(<AlbumDetailView albumId="album-1" title="K-FLIP+" />)
	expect((await screen.findByText(/KC2/)).textContent).toBe('KC2 (Feat. JMIN)')
	expect(screen.getByText(/Left Feet/).textContent).toBe('Left Feet feat. ZICO')
})
