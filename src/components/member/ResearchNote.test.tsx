import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apiFetch } from '@lib/api'
import ResearchDoc from '../writer/ResearchDoc'
import ResearchNote from './ResearchNote'

vi.mock('@lib/api', () => ({ apiFetch: vi.fn() }))

const NOTE = { status: 'done', result_md: '## 배경\n본문', refine_count: 0, model: null, finished_at: null, prompt_version: null, error: null }

afterEach(cleanup)

describe.each([
	['note', 'album-note', (id: string) => <ResearchNote albumId={id} variant="doc" />, '추가 조사'],
	['document', 'album-doc', (id: string) => <ResearchDoc albumId={id} subject={null} onQuote={() => {}} />, '추가 조사 요청'],
] as const)('research %s', (_, albumId, view, send) => {
	it('keeps the typed request when it could not be sent, and closes once it is', async () => {
		let fail = true
		vi.mocked(apiFetch).mockImplementation(async (_url, init) =>
			init?.method === 'POST' && fail ? null : Response.json(init?.method === 'POST' ? { ...NOTE, status: 'queued' } : NOTE))
		render(view(albumId))
		fireEvent.click(await screen.findByRole('button', { name: /추가 조사/ }))
		fireEvent.change(screen.getByRole('textbox'), { target: { value: '샘플 출처' } })

		fireEvent.click(screen.getByRole('button', { name: send }))
		expect(await screen.findByRole('alert')).toHaveTextContent('요청하지 못했어요')
		expect(screen.getByRole('textbox')).toHaveValue('샘플 출처')

		fail = false
		fireEvent.click(screen.getByRole('button', { name: send }))
		await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull())
		expect(screen.queryByRole('alert')).toBeNull()
	})
})
