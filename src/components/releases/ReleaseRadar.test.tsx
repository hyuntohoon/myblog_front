import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import ReleaseRadar from './ReleaseRadar'

const auth = vi.hoisted(() => ({ isLoggedIn: () => false, goLogin: vi.fn() }))
vi.mock('@lib/auth', () => auth)

it('opens the login-intent sheet for a signed-out visitor before leaving the site', async () => {
	render(<ReleaseRadar />)
	fireEvent.click(await screen.findByRole('button', { name: '로그인' }))

	expect(screen.getByRole('dialog', { name: '로그인하고 발매 레이더 보기' })).toBeInTheDocument()
	expect(auth.goLogin).not.toHaveBeenCalled()
	fireEvent.click(screen.getByRole('button', { name: 'Google로 계속하기' }))
	expect(auth.goLogin).toHaveBeenCalledWith(false, 'Google')
})
