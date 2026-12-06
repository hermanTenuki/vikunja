import type {Page} from '@playwright/test'
import {test, expect} from '../../support/fixtures'
import {BucketFactory} from '../../factories/bucket'
import {ProjectFactory} from '../../factories/project'
import {ProjectViewFactory} from '../../factories/project_view'
import {TaskFactory} from '../../factories/task'
import {TaskBucketFactory} from '../../factories/task_buckets'
import {createProjects} from './prepareProjects'

const CARD_VIEWS = [
	{
		name: 'List',
		kind: 0,
		card: '.list-view > .card',
		rows: '.single-task',
	},
	{
		name: 'Gantt',
		kind: 1,
		card: '.gantt-chart-container > .card',
		rows: '.gantt-rows [role=row]',
	},
	{
		name: 'Table',
		kind: 2,
		card: '.project-table > .loader-container > .card',
		rows: 'tbody > tr',
	},
]

for (const taskCount of [1, 24]) {
	for (const view of CARD_VIEWS) {
		test(`${view.name} scroll ends at the card with ${taskCount} task(s)`, async ({authenticatedPage: page}) => {
			const [project] = await createProjects()
			await TaskFactory.create(taskCount, {
				start_date: '2026-12-06T12:00:00Z',
				end_date: '2026-12-10T12:00:00Z',
			})
			const dateRange = view.name === 'Gantt' ? '?dateFrom=2026-12-01&dateTo=2027-03-31' : ''
			await page.goto(`/projects/${project.id}/${project.views[view.kind].id}${dateRange}`)

			const card = page.locator(view.card)
			const rows = card.locator(view.rows)
			await expect(rows).toHaveCount(taskCount)

			for (const [width, height] of [[1440, 1000], [1440, 510], [769, 510]]) {
				await page.setViewportSize({
					width,
					height,
				})
				if (width === 769) {
					await expect(page.getByRole('button', {name: 'View actions'})).toBeVisible()
				}
				await page.evaluate(() => window.scrollTo(0, 0))

				// Allow one pixel for rounding between element bounds and the document height.
				await expect.poll(() => card.evaluate(el => {
					const root = document.documentElement
					const cardBottom = el.getBoundingClientRect().bottom + window.scrollY
					return Math.abs(root.scrollHeight - Math.max(root.clientHeight, cardBottom))
				}), {message: `Document scroll range at ${width}×${height}`}).toBeLessThanOrEqual(1)

				if (view.name === 'Gantt' && width === 1440) {
					const chart = card.getByRole('application')
					await chart.evaluate(el => el.scrollTo(0, 0))
					await chart.locator('.gantt-timeline-months').hover({
						position: {
							x: 20,
							y: 20,
						},
					})
					await page.mouse.wheel(5000, 0)
					await expect(chart.locator('.gantt-timeline-days').getByRole('columnheader').last()).toBeInViewport()
				}

				if (taskCount > 1) {
					await expect(rows.last()).not.toBeInViewport()
					await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
					await expect(rows.last()).toBeInViewport()
				}
			}
		})
	}

	test(`Kanban fits the viewport with ${taskCount} task(s)`, async ({authenticatedPage: page}) => {
		await ProjectFactory.create(1, {is_archived: taskCount > 1})
		await ProjectViewFactory.create(1, {
			id: 4,
			project_id: 1,
			view_kind: 3,
			bucket_configuration_mode: 1,
		})
		await BucketFactory.create(6, {project_view_id: 4})
		await TaskFactory.create(taskCount)
		await TaskBucketFactory.create(taskCount, {
			bucket_id: 1,
			project_view_id: 4,
		})
		await page.goto('/projects/1/4')

		const board = page.locator('.kanban')
		const list = board.locator('.bucket .tasks').first()
		const cards = list.locator('.task')
		await expect(cards).toHaveCount(taskCount)

		for (const height of [1000, 510]) {
			for (const width of [1440, 769]) {
				await page.setViewportSize({
					width,
					height,
				})
				await expect.poll(() => page.evaluate(() => {
					const root = document.documentElement
					return root.scrollHeight - root.clientHeight
				}), {message: `Page overflow at ${width}×${height}`}).toBe(0)

				await expect.poll(() => board.evaluate(el => {
					const root = document.documentElement
					const bannerOffset = el.closest('.has-compact-view-actions')
						? Number.parseFloat(getComputedStyle(root).getPropertyValue('--bottom-banners-end-height')) || 0
						: 0
					return Math.abs(root.clientHeight - bannerOffset - el.getBoundingClientRect().bottom)
				}), {message: `Board bottom at ${width}×${height}`}).toBeLessThanOrEqual(1)

				if (width === 1440) {
					await board.evaluate(el => el.scrollTo(0, 0))
					await list.evaluate(el => el.scrollTo(0, 0))
					if (taskCount > 1) {
						await expect(cards.last()).not.toBeInViewport()
						await list.hover()
						await page.mouse.wheel(0, 2500)
						await expect(cards.last()).toBeInViewport()
					}

					const lastBucket = board.locator('[data-bucket-id]').last()
					await expect(lastBucket).not.toBeInViewport()
					await board.locator('.bucket-header').first().hover()
					await page.mouse.wheel(5000, 0)
					await expect(lastBucket).toBeInViewport()
				}
			}
		}
	})
}

async function simulateBrowserControls(page: Page) {
	// Headless Chromium keeps vh and dvh equal. Model a taller legacy viewport for minimum heights.
	await page.evaluate(() => {
		function expandLegacyMinimumHeights(rules: CSSRuleList) {
			for (const rule of rules) {
				if (rule instanceof CSSGroupingRule) {
					expandLegacyMinimumHeights(rule.cssRules)
				}
				if (!(rule instanceof CSSStyleRule)) {
					continue
				}
				for (const property of ['min-height', 'min-block-size']) {
					const value = rule.style.getPropertyValue(property)
					if (/\b100vh\b/.test(value)) {
						rule.style.setProperty(property, value.replace(/\b100vh\b/g, 'calc(100dvh + 96px)'))
					}
				}
			}
		}

		for (const sheet of document.styleSheets) {
			if (!sheet.href || new URL(sheet.href).origin === location.origin) {
				expandLegacyMinimumHeights(sheet.cssRules)
			}
		}
	})
}

const tabletLandscape = {
	width: 1180,
	height: 820,
}
const tabletPortrait = {
	width: tabletLandscape.height,
	height: tabletLandscape.width,
}

test.describe('Landscape touch tablet', () => {
	test.use({
		isMobile: true,
		hasTouch: true,
		deviceScaleFactor: 2,
		viewport: tabletLandscape,
	})

	const views = [...CARD_VIEWS, {
		name: 'Kanban',
		kind: 3,
		card: '.kanban',
		rows: '.bucket .tasks .task',
	}]

	for (const taskCount of [1, 24]) {
		test(`Project scrolling with ${taskCount} task(s)`, async ({authenticatedPage: page}) => {
			const [project] = await createProjects()
			const kanbanViewId = project.views[3].id
			await BucketFactory.create(6, {project_view_id: kanbanViewId})
			await TaskFactory.create(taskCount, {
				start_date: '2026-12-06T12:00:00Z',
				end_date: '2026-12-10T12:00:00Z',
			})
			await TaskBucketFactory.create(taskCount, {
				bucket_id: 1,
				project_view_id: kanbanViewId,
			})

			for (const view of views) {
				const dateRange = view.name === 'Gantt' ? '?dateFrom=2026-12-01&dateTo=2027-03-31' : ''
				await page.setViewportSize(taskCount === 1 ? tabletLandscape : tabletPortrait)
				await page.goto(`/projects/${project.id}/${project.views[view.kind].id}${dateRange}`)

				const card = page.locator(view.card)
				const rows = card.locator(view.rows)
				await expect(rows).toHaveCount(taskCount)
				if (taskCount > 1) {
					await page.setViewportSize(tabletLandscape)
				}
				expect(await page.evaluate(() =>
					matchMedia('(orientation: landscape) and (hover: none) and (pointer: coarse)').matches,
				)).toBe(true)
				await expect(page.getByRole('button', {name: 'View actions'})).toBeVisible()
				await simulateBrowserControls(page)

				await expect.poll(() => card.evaluate(el => {
					const root = document.documentElement
					const bottom = el.getBoundingClientRect().bottom + window.scrollY
					return root.scrollHeight - Math.max(root.clientHeight, bottom)
				}), {message: `${view.name} scroll beyond its content`}).toBeLessThanOrEqual(1)

				if (view.name === 'Kanban') {
					await expect.poll(() => page.evaluate(() =>
						document.documentElement.scrollHeight - document.documentElement.clientHeight,
					)).toBe(0)

					if (taskCount > 1) {
						const column = card.locator('.bucket .tasks').first()
						await expect(rows.last()).not.toBeInViewport()
						await column.evaluate(el => el.scrollTo(0, el.scrollHeight))
						await expect.poll(() => column.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
					}
				} else if (taskCount > 1) {
					await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
				}
				await expect(rows.last()).toBeInViewport()

				if (view.name === 'Kanban' || view.name === 'Gantt') {
					await page.evaluate(() => window.scrollTo(0, 0))
					const scroller = view.name === 'Gantt' ? card.getByRole('application') : card
					const lastItem = view.name === 'Gantt'
						? scroller.locator('.gantt-timeline-days').getByRole('columnheader').last()
						: scroller.locator('[data-bucket-id]').last()
					await expect(lastItem).not.toBeInViewport()
					await scroller.evaluate(el => el.scrollTo(el.scrollWidth, 0))
					await expect(lastItem).toBeInViewport()
				}
			}
		})
	}
})
