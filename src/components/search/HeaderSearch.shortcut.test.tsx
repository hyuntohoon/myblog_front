import { render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import HeaderSearch from './HeaderSearch'

afterEach(() => vi.restoreAllMocks())

it.each([['Win32', 'Ctrl K'], ['MacIntel', '⌘K']])('on %s the field shows %s', (platform, hint) => {
	vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue(platform)
	render(<HeaderSearch />)
	expect(screen.getByText(/K$/).textContent).toBe(hint)
})
