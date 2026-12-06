import type {CDPSession, Locator, Page} from '@playwright/test'
import {expect, test} from '../../support/fixtures'
import {BucketFactory} from '../../factories/bucket'
import {TaskFactory} from '../../factories/task'
import {TaskBucketFactory} from '../../factories/task_buckets'
import {createProjects} from './prepareProjects'

const landscape = {width: 1180, height: 820}
const portrait = {width: 820, height: 1180}
const iPadDesktopUserAgent = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 ' +
	'(KHTML, like Gecko) Version/18.0 Safari/605.1.15'
const androidUserAgent = 'Mozilla/5.0 (Linux; Android 13; K) AppleWebKit/537.36 ' +
	'(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const landscapeTouch = {
	viewport: landscape,
	screen: landscape,
	isMobile: true,
	hasTouch: true,
	deviceScaleFactor: 2,
}

async function setTabletOrientation(page: Page, cdp: CDPSession, orientation: 'landscape' | 'portrait') {
	const size = orientation === 'landscape' ? landscape : portrait
	await cdp.send('Emulation.setDeviceMetricsOverride', {
		...size,
		screenWidth: size.width,
		screenHeight: size.height,
		deviceScaleFactor: 2,
		mobile: true,
		screenOrientation: orientation === 'landscape'
			? {type: 'landscapePrimary', angle: 90}
			: {type: 'portraitPrimary', angle: 0},
	})
	await cdp.send('Emulation.setTouchEmulationEnabled', {
		enabled: true,
		maxTouchPoints: 5,
	})
	await expect.poll(() => page.evaluate(() => ({
		orientation: screen.orientation.type,
		touchPoints: navigator.maxTouchPoints,
	}))).toEqual({
		orientation: `${orientation}-primary`,
		touchPoints: 5,
	})
}

async function expectFloatingToggle(board: Locator, toggle: Locator) {
	await expect.poll(() => board.evaluate(el => window.innerWidth - el.getBoundingClientRect().right))
		.toBeCloseTo(0, 0)
	const button = await toggle.boundingBox()
	if (!button) {
		throw new Error('The kanban toggle has no bounds')
	}
	expect(button.width).toBeGreaterThanOrEqual(44)
	expect(button.height).toBeGreaterThanOrEqual(44)
	const boardReceivesInputBesideToggle = await board.evaluate((el, {x, y, height}) =>
		el.contains(document.elementFromPoint(x - 2, y + height / 2)), button)
	expect(boardReceivesInputBesideToggle).toBe(true)
}

test.describe('iPad with a desktop user agent', () => {
	test.use({
		...landscapeTouch,
		userAgent: iPadDesktopUserAgent,
	})

	test('expands the board, keeps it interactive, and restores its navigation', async ({authenticatedPage: page}) => {
		const [project] = await createProjects()
		const kanbanView = project.views[3]
		const buckets = await BucketFactory.create(6, {project_view_id: kanbanView.id})
		const tasks = await TaskFactory.create(24, {title: index => `Tablet task ${index + 1}`})
		await TaskBucketFactory.create(tasks.length, {
			bucket_id: buckets[0].id,
			project_view_id: kanbanView.id,
		})
		const cdp = await page.context().newCDPSession(page)
		await setTabletOrientation(page, cdp, 'landscape')
		const listPath = `/projects/${project.id}/${project.views[0].id}`
		const kanbanPath = `/projects/${project.id}/${kanbanView.id}`
		await page.goto(listPath)

		const expand = page.getByRole('button', {name: 'Expand kanban'})
		const restore = page.getByRole('button', {name: 'Restore kanban layout'})
		const header = page.getByRole('banner', {name: 'main navigation'})
		const sidebar = page.getByRole('navigation', {name: 'Main navigation'})
		const viewActions = page.getByRole('button', {name: 'View actions'})
		await expect(expand).toBeHidden()
		await viewActions.tap()
		await page.getByRole('link', {name: kanbanView.title}).tap()
		await expect(page).toHaveURL(kanbanPath)

		const board = page.locator('.kanban')
		const column = board.locator('.bucket .tasks').first()
		const cards = column.locator('.task-item')
		const bucketsOnBoard = board.locator('[data-bucket-id]')
		const lastBucket = bucketsOnBoard.last()
		await expect(cards).toHaveCount(tasks.length)
		await expect(sidebar).toBeInViewport()
		await expectFloatingToggle(board, expand)
		await expect(lastBucket).not.toBeInViewport()
		await board.locator('.bucket-header').first().hover()
		await page.mouse.wheel(5000, 0)
		await expect(lastBucket).toBeInViewport({ratio: 0.99})
		await lastBucket.locator('.bucket-header').hover()
		await page.mouse.wheel(-5000, 0)
		await expect(bucketsOnBoard.first()).toBeInViewport({ratio: 0.99})

		await expand.focus()
		await expand.press('Enter')
		await expect(restore).toBeFocused()
		await expect(restore).toHaveCSS('outline-style', 'solid')
		await expect(header).toBeHidden()
		await expect(sidebar).toBeHidden()

		await setTabletOrientation(page, cdp, 'portrait')
		await expect(restore).toBeHidden()
		await expect(expand).toBeHidden()
		await expect(header).toBeVisible()
		await setTabletOrientation(page, cdp, 'landscape')
		await expect(expand).toBeVisible()

		await expand.tap()
		await page.goBack()
		await expect(page).toHaveURL(listPath)
		await expect(header).toBeVisible()
		await expect(restore).toBeHidden()
		await page.goForward()
		await expect(page).toHaveURL(kanbanPath)
		await expect(expand).toBeVisible()
		await expand.tap()
		await expect(restore).toBeVisible()
		await expect.poll(() => board.evaluate(el => {
			const {top, bottom} = el.getBoundingClientRect()
			const bannerHeight = getComputedStyle(document.documentElement).getPropertyValue('--bottom-banners-end-height')
			const availableBottom = window.innerHeight - (Number.parseFloat(bannerHeight) || 0)
			return Math.max(Math.abs(top), Math.abs(availableBottom - bottom))
		})).toBeLessThanOrEqual(1)
		await expectFloatingToggle(board, restore)

		await expect(cards.last()).not.toBeInViewport()
		await column.hover()
		await page.mouse.wheel(0, 4000)
		const lastCard = cards.last()
		await expect(lastCard).toBeInViewport()
		await lastCard.tap()
		const taskDetail = page.getByRole('dialog', {name: 'Task detail'})
		await expect(taskDetail).toBeVisible()
		await expect(taskDetail.locator('h1[contenteditable]')).toContainText(tasks[tasks.length - 1].title)
		await taskDetail.getByRole('button', {name: 'Close dialog'}).tap()
		await expect(taskDetail).toBeHidden()
		await expect(restore).toBeInViewport()
		await expect(lastCard).toBeInViewport()

		await expect(lastBucket).not.toBeInViewport()
		await board.locator('.bucket-header').first().hover()
		await page.mouse.wheel(5000, 0)
		await expect(lastBucket).toBeInViewport({ratio: 0.99})
		await restore.focus()
		await restore.press('Enter')
		await expect(expand).toBeFocused()
		await expect(header).toBeVisible()
		await expect(sidebar).toBeInViewport()
	})
})

for (const profile of [
	{
		name: 'desktop with the same viewport',
		options: {viewport: landscape},
		canExpand: false,
	},
	{
		name: 'touchscreen Windows desktop with the same viewport',
		options: {
			viewport: landscape,
			hasTouch: true,
			userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
				'(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
		},
		canExpand: false,
	},
	{
		name: 'Android tablet',
		options: {...landscapeTouch, userAgent: androidUserAgent},
		canExpand: true,
	},
	{
		name: 'Android phone',
		options: {
			...landscapeTouch,
			viewport: {width: 915, height: 412},
			screen: {width: 915, height: 412},
			userAgent: androidUserAgent.replace('Safari', 'Mobile Safari'),
		},
		canExpand: false,
	},
]) {
	test.describe(profile.name, () => {
		test.use(profile.options)

		test('only offers the expand button on the tablet board', async ({authenticatedPage: page}) => {
			const [project] = await createProjects()
			const kanbanView = project.views[3]
			await BucketFactory.create(1, {project_view_id: kanbanView.id})
			if (profile.canExpand) {
				const cdp = await page.context().newCDPSession(page)
				await setTabletOrientation(page, cdp, 'landscape')
			}
			await page.goto(`/projects/${project.id}/${kanbanView.id}`)

			await expect(page.locator('.kanban')).toBeVisible()
			expect(await page.evaluate(() => matchMedia('(orientation: landscape)').matches)).toBe(true)
			const expand = page.getByRole('button', {name: 'Expand kanban'})
			if (profile.canExpand) {
				await expect(expand).toBeInViewport()
			} else {
				await expect(expand).toBeHidden()
			}
		})
	})
}
