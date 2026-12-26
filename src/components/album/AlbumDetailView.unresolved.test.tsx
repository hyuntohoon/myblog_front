// An album the catalog does not have (opened by its Spotify id) used to show an
// empty card with only a year. It is not a failed load, and says so.
import { render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { AlbumDetailView } from './AlbumDetailView'

vi.mock('@lib/albumDetail', () => ({
	getCachedAlbumDetail: () => null,
	fetchAlbumDetail: () => Promise.resolve(null),
}))
vi.mock('./AlbumRatingBlock', () => ({ default: () => null }))

const NOT_IN_CATALOG = '아직 카탈로그에 없는 앨범이에요'

it('says the album is not in the catalog and links the artist', async () => {
	render(<AlbumDetailView albumId="sp-1" title="Bayede" artist="Nobuhle" year={2026} interactive={false} notInCatalog={{ artistId: 'ar-1' }} />)
	expect(await screen.findByText(NOT_IN_CATALOG)).toBeInTheDocument()
	expect(screen.getByRole('link', { name: /Nobuhle/ })).toHaveAttribute('href', expect.stringContaining('ar-1'))
})

it('has no artist link when the artist id is unknown', async () => {
	render(<AlbumDetailView albumId="sp-1" title="Bayede" artist="Nobuhle" interactive={false} notInCatalog={{}} />)
	await screen.findByText(NOT_IN_CATALOG)
	expect(screen.queryByRole('link')).toBeNull()
})

it('keeps the load-failure message when the catalog did not say it lacks the album', async () => {
	render(<AlbumDetailView albumId="album-1" title="Kid A" />)
	expect(await screen.findByText('상세 정보를 불러오지 못했습니다')).toBeInTheDocument()
	expect(screen.queryByText(NOT_IN_CATALOG)).toBeNull()
})
