import type { Page } from '@playwright/test'
import type { ApiMock } from './fixtures'
import { emptyCalendar, unifiedMiles } from './data'
import { expect, test } from './fixtures'

// Back and Forward over the entries a page writes for itself. Astro's router
// ignores a pop onto an entry with a null state: the address changed and the
// page did not (UX audit 2026-12-25). Only a real browser running the real
// router shows it. /genres/ stands in for "another page" — the API-free build
// has no artist pages.

function mockCalendar(api: ApiMock) {
	api.on('GET', '/api/music/releases/calendar', (_req, url) => ({
		json: emptyCalendar(url.searchParams.get('from')!, url.searchParams.get('to')!),
	}))
}

function masthead(page: Page, name: string) {
	return page.getByRole('navigation', { name: 'Primary navigation' }).getByRole('link', { name })
}

test('Back from another page returns to the releases calendar', async ({ page, api }) => {
	mockCalendar(api)
	await page.goto('/')
	await masthead(page, '발매').click()
	const next = page.getByRole('button', { name: /다음/ })
	await expect(next).toBeVisible()

	await masthead(page, '장르').click()
	await expect(page).toHaveURL(/\/genres\/$/)
	await expect(next).toHaveCount(0)

	await page.goBack()
	await expect(page).toHaveURL(/\/releases\/$/)
	await expect(next).toBeVisible()
	await page.goForward()
	await expect(page).toHaveURL(/\/genres\/$/)
	await expect(next).toHaveCount(0)
})

test('Back from another page returns to a search typed on /search', async ({ page, api }) => {
	api.on('GET', '/api/music/search/unified', { json: unifiedMiles })
	await page.goto('/search/')
	await page.locator('#gs-page-search').fill('miles')
	const result = page.getByRole('heading', { name: 'Kind of Blue' })
	await expect(result).toBeVisible()
	await expect(page).toHaveURL(/\?q=miles$/)

	await masthead(page, '장르').click()
	await expect(result).toHaveCount(0)
	await page.goBack()
	await expect(page).toHaveURL(/\?q=miles$/)
	await expect(result).toBeVisible()
})

test('Back and Forward step through the months, without reloading the page', async ({ page, api }) => {
	mockCalendar(api)
	await page.goto('/releases/?month=2026-03')
	await expect(page.getByText('3월', { exact: true })).toBeVisible()
	await page.evaluate(() => document.addEventListener('astro:before-swap', () => document.body.setAttribute('data-swapped', '')))

	const next = page.getByRole('button', { name: /다음/ })
	await next.click()
	await expect(page.getByText('4월', { exact: true })).toBeVisible()
	await next.click()
	await expect(page.getByText('5월', { exact: true })).toBeVisible()

	await page.goBack()
	await expect(page.getByText('4월', { exact: true })).toBeVisible()
	await expect(page).toHaveURL(/month=2026-04$/)
	await page.goBack()
	await expect(page.getByText('3월', { exact: true })).toBeVisible()
	await page.goForward()
	await expect(page.getByText('4월', { exact: true })).toBeVisible()
	expect(await page.locator('body').getAttribute('data-swapped')).toBeNull()
})

test('Forward still runs forward after leaving a page that wrote its own entries', async ({ page, api }) => {
	mockCalendar(api)
	await page.goto('/releases/?month=2026-03')
	await page.getByRole('button', { name: /다음/ }).click()
	await expect(page.getByText('4월', { exact: true })).toBeVisible()
	await masthead(page, '장르').click()
	await expect(page).toHaveURL(/\/genres\/$/)
	const directions: string[] = []
	await page.exposeFunction('noteDirection', (d: string) => directions.push(d))
	await page.evaluate(() => document.addEventListener('astro:before-preparation', (e) => {
		void (window as unknown as { noteDirection: (d: string) => void }).noteDirection((e as Event & { direction: string }).direction)
	}))

	await page.goBack()
	await expect(page.getByText('4월', { exact: true })).toBeVisible()
	await page.goForward()
	await expect(page).toHaveURL(/\/genres\/$/)
	await expect(page.getByText('4월', { exact: true })).toHaveCount(0)
	expect(directions).toEqual(['back', 'forward'])
})
