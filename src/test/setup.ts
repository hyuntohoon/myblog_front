// Vitest global setup: jest-dom matchers + automatic React tree cleanup so tests
// don't leak DOM/state into one another. Loaded via vitest.config.ts setupFiles.
import { cleanup } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { afterEach } from 'vitest'

afterEach(() => {
  cleanup()
})

// jsdom has no layout, so nothing ever comes into view. Tests that need an
// arrival stub their own observer.
if (typeof IntersectionObserver === 'undefined') {
	globalThis.IntersectionObserver = class {
		observe() {}
		disconnect() {}
	} as unknown as typeof IntersectionObserver
}
