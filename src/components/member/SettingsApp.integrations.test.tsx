// M10 — a failed GET /api/integrations was shown as "not connected", with connect
// buttons for accounts that are connected.
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'

const apiFetch = vi.hoisted(() => vi.fn())
vi.mock('@lib/api', () => ({ apiFetch }))
vi.mock('@lib/auth', () => ({ logout: vi.fn() }))

const { default: SettingsApp } = await import('./SettingsApp')

const ME = { handle: 'park', display_name: 'Park', created_at: '2026-01-01T00:00:00Z' }
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body })
let integrations: unknown[]

beforeEach(() => {
	integrations = []
	apiFetch.mockReset().mockImplementation(async (url: string) =>
		url.endsWith('/api/me') ? ok(ME) : integrations.shift())
})

it.each([
	['a server error', { ok: false, status: 503 }],
	['no answer', null],
])('shows a retry, not a connect button, after %s', async (_label, failure) => {
	integrations = [failure, ok({ integrations: [{ provider: 'lastfm', status: 'connected', username: 'park-fm' }] })]
	render(<SettingsApp />)

	const retry = await screen.findByRole('button', { name: '다시 시도' })
	expect(screen.getByText('불러오지 못했어요.')).toBeInTheDocument()
	expect(screen.queryByRole('button', { name: 'Spotify 연결' })).toBeNull()
	expect(screen.queryByRole('button', { name: '연결' })).toBeNull()

	fireEvent.click(retry)
	expect(await screen.findByText('park-fm')).toBeInTheDocument()
	expect(screen.queryByText('불러오지 못했어요.')).toBeNull()
})

it('still offers to connect when the answer really is empty', async () => {
	integrations = [ok({ integrations: [] })]
	render(<SettingsApp />)

	expect(await screen.findByRole('button', { name: 'Spotify 연결' })).toBeInTheDocument()
	expect(screen.getByRole('button', { name: '연결' })).toBeInTheDocument()
})
