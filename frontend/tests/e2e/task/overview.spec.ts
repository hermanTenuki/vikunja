import {test, expect} from '../../support/fixtures'
import {ProjectFactory} from '../../factories/project'
import {ProjectViewFactory} from '../../factories/project_view'
import {TaskFactory} from '../../factories/task'
import {BucketFactory} from '../../factories/bucket'
import {TaskBucketFactory} from '../../factories/task_buckets'
import {TaskCommentFactory} from '../../factories/task_comment'
import {LabelFactory} from '../../factories/labels'
import {LabelTaskFactory} from '../../factories/label_task'
import {updateUserSettings} from '../../support/updateUserSettings'
import {createDefaultViews} from '../project/prepareProjects'
import type {APIRequestContext} from '@playwright/test'

const DAY = 24 * 60 * 60 * 1000

const upcomingRows = '[data-cy="homeTaskSection"][data-kind="upcoming"] .task'
const favoritesSection = '[data-cy="homeTaskSection"][data-kind="favorites"]'

function inDays(days: number) {
	return new Date(Date.now() + days * DAY).toISOString()
}

async function seedTasks(numberOfTasks = 50, startDueDate = new Date()) {
	const project = (await ProjectFactory.create())[0]
	const views = await createDefaultViews(project.id)
	await BucketFactory.create(1, {
		project_view_id: views[3].id,
	})
	const tasks = []
	let dueDate = startDueDate
	for (let i = 0; i < numberOfTasks; i++) {
		const now = new Date()
		dueDate = new Date(new Date(dueDate).setDate(dueDate.getDate() + 2))
		tasks.push({
			id: i + 1,
			project_id: project.id,
			done: false,
			created_by_id: 1,
			title: 'Test Task ' + i,
			index: i + 1,
			due_date: dueDate.toISOString(),
			created: now.toISOString(),
			updated: now.toISOString(),
		})
	}
	await TaskFactory.seed(TaskFactory.table, tasks)
	return {tasks, project}
}

// One project with a manual kanban (Backlog, In progress, Cancelled), starred so that it shows up as a board tile.
async function seedKanban(apiContext: APIRequestContext, userToken: string, attentionTitle = 'In progress') {
	const [project] = await ProjectFactory.create(1, {title: 'Goals'})
	const [view] = await ProjectViewFactory.create(1, {
		id: 1,
		project_id: project.id,
		view_kind: 3,
		bucket_configuration_mode: 1,
	})
	const [backlog, inProgress, cancelled] = await BucketFactory.create(3, {
		project_view_id: view.id,
		title: (i: number) => ['Backlog', attentionTitle, 'Cancelled'][i - 1],
	})
	const starred = await apiContext.post(`projects/${project.id}`, {
		headers: {Authorization: `Bearer ${userToken}`},
		data: {title: project.title, is_favorite: true},
	})
	expect(starred.ok()).toBeTruthy()
	return {project, view, backlog, inProgress, cancelled}
}

async function seedTaskInBucket(
	bucket: {id: number},
	view: {id: number},
	task: {id: number, project_id: number, title: string, due_date?: string},
	enteredAt?: string,
) {
	await TaskFactory.create(1, task, false)
	await TaskBucketFactory.create(1, {
		task_id: task.id,
		bucket_id: bucket.id,
		project_view_id: view.id,
		entered_at: enteredAt,
	}, false)
}

test.describe('Home Page Task Overview', () => {
	test('Should show a task in a bucket marked for the home page as an attention card', async ({authenticatedPage: page, apiContext, userToken}) => {
		const {project, view, backlog, inProgress} = await seedKanban(apiContext, userToken)
		await seedTaskInBucket(inProgress, view, {id: 1, project_id: project.id, title: 'Pick the hardware'})
		await seedTaskInBucket(backlog, view, {id: 2, project_id: project.id, title: 'Someday task'})
		await updateUserSettings(apiContext, userToken, {frontend_settings: {home_attention_bucket_ids: [inProgress.id]}})

		await page.goto('/')

		const cards = page.locator('[data-cy="homeAttentionCard"]')
		await expect(cards).toHaveCount(1)
		await expect(cards.first()).toContainText('Pick the hardware')
		await expect(cards.first().locator('[data-cy="homeAttentionBucket"]')).toHaveText('In progress')
		await expect(page.locator('[data-cy="homeAttentionTotal"]')).toHaveText('1')

		await cards.first().click()
		await expect(page).toHaveURL(/\/tasks\/1$/)
	})

	test('Aligns the badges at the bottom of attention cards with different title lengths', async ({
		authenticatedPage: page,
		apiContext,
		userToken,
	}) => {
		const {project, view, inProgress} = await seedKanban(apiContext, userToken)
		const dueDate = inDays(5)
		await seedTaskInBucket(inProgress, view, {
			id: 1,
			project_id: project.id,
			title: 'Short title',
			due_date: dueDate,
		})
		await seedTaskInBucket(inProgress, view, {
			id: 2,
			project_id: project.id,
			title: 'A longer title that wraps to multiple lines inside an attention card on the home page',
			due_date: dueDate,
		})
		await updateUserSettings(apiContext, userToken, {frontend_settings: {home_attention_bucket_ids: [inProgress.id]}})

		await page.setViewportSize({width: 1440, height: 900})
		await page.goto('/')
		const cards = page.getByTestId('homeAttentionCard')
		await expect(cards).toHaveCount(2)
		await page.evaluate(() => document.fonts.ready)

		const readLayout = () => cards.evaluateAll(elements => elements.map(card => {
			const box = card.getBoundingClientRect()
			const meta = card.querySelector('.home-attention-card__meta')!.getBoundingClientRect()
			const title = card.querySelector('.home-attention-card__title')!.getBoundingClientRect()
			const footer = card.querySelector('.home-attention-card__footer')!.getBoundingClientRect()
			const style = getComputedStyle(card)
			return {
				id: Number(card.getAttribute('data-task-id')),
				top: box.top,
				bottom: box.bottom,
				left: box.left,
				metaOffset: meta.top - box.top,
				titleHeight: title.height,
				footerGap: box.bottom - footer.bottom,
				bottomInset: parseFloat(style.paddingBlockEnd) + parseFloat(style.borderBlockEndWidth),
			}
		}).sort((a, b) => a.id - b.id))

		const [short, long] = await readLayout()
		expect(long.titleHeight).toBeGreaterThan(short.titleHeight)
		expect(short.left).not.toBeCloseTo(long.left, 0)
		expect(short.top).toBeCloseTo(long.top, 0)
		expect(short.bottom).toBeCloseTo(long.bottom, 0)
		expect(short.metaOffset).toBeCloseTo(long.metaOffset, 0)
		expect(short.footerGap).toBeCloseTo(short.bottomInset, 0)
		expect(long.footerGap).toBeCloseTo(long.bottomInset, 0)

		await page.setViewportSize({width: 375, height: 667})
		const [narrowShort, narrowLong] = await readLayout()
		expect(narrowShort.left).toBeCloseTo(narrowLong.left, 0)
		const [first, second] = [narrowShort, narrowLong].sort((a, b) => a.top - b.top)
		expect(second.top).toBeGreaterThan(first.bottom)
		expect(narrowShort.footerGap).toBeCloseTo(narrowShort.bottomInset, 0)
		expect(narrowLong.footerGap).toBeCloseTo(narrowLong.bottomInset, 0)
	})

	test('Matches home card footer badge heights to Kanban', async ({
		authenticatedPage: page,
		apiContext,
		userToken,
	}) => {
		const {project, view, inProgress, cancelled} = await seedKanban(apiContext, userToken, 'In progress this week')
		const tasks = [
			{
				id: 1,
				title: 'Ordinary deadline',
				due_date: inDays(40),
				priority: 1,
				description: '<span data-checked="true"></span><span data-checked="false"></span>',
			},
			{
				id: 2,
				title: 'Upcoming deadline',
				due_date: inDays(20),
				priority: 2,
			},
			{
				id: 3,
				title: 'Urgent deadline',
				due_date: inDays(5),
				priority: 3,
			},
			{
				id: 4,
				title: 'Overdue deadline',
				due_date: inDays(-2),
				priority: 4,
			},
			{
				id: 5,
				title: 'Sleeping task',
				start_date: inDays(25),
				due_date: inDays(30),
				priority: 5,
			},
			{id: 6, title: 'Done task', done: true},
			{
				id: 7,
				title: 'No priority or deadline',
				priority: 0,
			},
		]
		for (const task of tasks) {
			await seedTaskInBucket(task.done ? cancelled : inProgress, view, {
				...task,
				project_id: project.id,
			}, inDays(-9))
		}
		await TaskCommentFactory.create(1, {task_id: 1})
		await updateUserSettings(apiContext, userToken, {frontend_settings: {home_attention_bucket_ids: [inProgress.id]}})

		const kanbanUrl = `/projects/${project.id}/${view.id}`
		await page.goto(kanbanUrl)
		const doneBadge = page.locator('.kanban-card .kanban-card__done')
		await expect(doneBadge).toBeVisible()
		const compact = await doneBadge.evaluate(el => {
			const style = getComputedStyle(el)
			return {
				height: el.getBoundingClientRect().height,
				paddingBlock: style.paddingBlock,
				paddingInline: style.paddingInline,
			}
		})

		const taskBadges = '.due-date-badge, [data-cy="sleepBadge"]'
		const kanbanBadges = page.locator('.kanban-card').locator(taskBadges)
		await expect(kanbanBadges).toHaveCount(5)
		for (const badge of await kanbanBadges.all()) {
			expect(await badge.evaluate(el => el.getBoundingClientRect().height)).toBeCloseTo(compact.height, 0)
			await expect(badge).toHaveCSS('padding-inline', compact.paddingInline)
		}

		await page.goto('/')
		const cards = page.getByTestId('homeAttentionCard')
		await expect(cards).toHaveCount(6)
		const cardFor = (id: number) => cards.and(page.locator(`[data-task-id="${id}"]`))
		for (const [index, label] of ['Low', 'Medium', 'High', 'Urgent', 'DO NOW'].entries()) {
			await expect(cardFor(index + 1).locator('.priority-label')).toHaveText(label)
		}
		for (const [index, state] of ['plain', 'horizon', 'soon', 'overdue'].entries()) {
			await expect(cardFor(index + 1).locator(`.due-date-badge.is-${state}`)).toBeVisible()
		}
		await expect(cardFor(5).getByTestId('sleepBadge')).toBeVisible()
		await expect(cardFor(5).locator('.due-date-badge')).toHaveCount(0)
		await expect(cardFor(5).getByTestId('homeAttentionAge')).toHaveCount(0)
		await expect(cardFor(7).locator('.priority-label, .due-date-badge')).toHaveCount(0)
		await expect(cardFor(1).locator('.checklist-summary')).toBeVisible()
		await expect(cardFor(1).locator('.comment-count')).toBeVisible()

		const homeBadges = cards.locator([
			taskBadges,
			'[data-cy="homeAttentionBucket"]',
			'[data-cy="homeAttentionAge"]',
			'.priority-label',
			'.checklist-summary',
			'.comment-count',
		].join(', '))
		for (const width of [1440, 768, 375]) {
			await page.setViewportSize({
				width,
				height: 900,
			})
			await page.goto(kanbanUrl)
			const referenceBadges = page.locator('.kanban-card[data-task-id="1"] .footer')
				.locator('.priority-label, .time-in-bucket')
			await expect(referenceBadges).toHaveCount(2)
			const [priorityHeight, footerHeight] = await referenceBadges.evaluateAll(badges =>
				badges.map(badge => badge.getBoundingClientRect().height),
			)
			expect(footerHeight).toBeCloseTo(priorityHeight, 0)

			await page.goto('/')
			await expect(homeBadges).toHaveCount(23)
			await page.evaluate(() => document.fonts.ready)
			const metrics = await homeBadges.evaluateAll(badges => badges.map(badge => {
				const bounds = badge.getBoundingClientRect()
				const row = badge.parentElement!
				const rowBounds = row.getBoundingClientRect()
				const icon = badge.querySelector('svg')?.getBoundingClientRect()
				const style = getComputedStyle(badge)
				return {
					label: badge.textContent?.trim(),
					inFooter: row.classList.contains('home-attention-card__footer'),
					height: bounds.height,
					paddingBlock: style.paddingBlock,
					paddingInline: style.paddingInline,
					iconOffset: icon ? (icon.top + icon.bottom - bounds.top - bounds.bottom) / 2 : null,
					fitsRow: bounds.left >= rowBounds.left - .5 && bounds.right <= rowBounds.right + .5,
					fitsViewport: bounds.left >= 0 && bounds.right <= window.innerWidth,
				}
			}))
			await test.info().attach(`Badge sizes at ${width}px`, {
				body: JSON.stringify({compact, footerHeight, metrics}),
				contentType: 'application/json',
			})
			for (const badge of metrics) {
				const context = `${badge.label} at ${width}px`
				expect(badge.height, context).toBeCloseTo(badge.inFooter ? footerHeight : compact.height, 0)
				expect(badge.paddingBlock, context).toBe(compact.paddingBlock)
				expect(badge.paddingInline, context).toBe(compact.paddingInline)
				if (badge.iconOffset !== null) {
					expect(badge.iconOffset, context).toBeCloseTo(0, 0)
				}
				expect(badge.fitsRow, context).toBe(true)
				expect(badge.fitsViewport, context).toBe(true)
			}
		}
	})

	test.describe('Bottom spacing', () => {
		test.use({
			hasTouch: true,
			isMobile: true,
		})

		test('Leaves space below the last home section at the end of the document', async ({authenticatedPage: page}) => {
			await seedTasks(12, new Date(Date.now() - 30 * DAY))
			await page.goto('/')
			const section = page.getByTestId('homeTaskSection')
			await expect(section).toHaveAttribute('data-kind', 'upcoming')
			await expect(section.locator('.task')).toHaveCount(10)
			await page.evaluate(() => document.fonts.ready)

			const banner = page.locator('.add-to-home-screen')
			for (const [width, height, hasBanner] of [
				[390, 440, true],
				[740, 360, true],
				[810, 690, false],
				[1080, 440, false],
				[1440, 440, false],
				[390, 440, true],
			] as const) {
				await page.setViewportSize({width, height})
				await expect(banner).toBeVisible({visible: hasBanner})
				await expect.poll(() => section.evaluate(section => {
					const scroller = document.scrollingElement!
					scroller.scrollTop = scroller.scrollHeight
					const bannerBounds = document.querySelector('.add-to-home-screen')?.getBoundingClientRect()
					const visibleBottom = bannerBounds?.height ? bannerBounds.top : window.innerHeight
					const gap = visibleBottom - section.getBoundingClientRect().bottom
					return scroller.scrollTop > 0 ? Math.abs(gap - 24) : Math.max(0, 24 - gap)
				}), {message: `Gap below the section at ${width}×${height}`}).toBeLessThanOrEqual(1)
			}
		})
	})

	test('Should leave a task in a bucket hidden from the home page out of the upcoming deadlines and the board tile', async ({authenticatedPage: page, apiContext, userToken}) => {
		const {project, view, backlog, cancelled} = await seedKanban(apiContext, userToken)
		await seedTaskInBucket(cancelled, view, {id: 1, project_id: project.id, title: 'Cancelled soon', due_date: inDays(2)})
		await seedTaskInBucket(backlog, view, {id: 2, project_id: project.id, title: 'Visible soon', due_date: inDays(4)})
		await updateUserSettings(apiContext, userToken, {frontend_settings: {home_hidden_bucket_ids: [cancelled.id]}})

		await page.goto('/')

		const rows = page.locator(upcomingRows)
		await expect(rows).toHaveCount(1)
		await expect(rows.first()).toContainText('Visible soon')
		const legend = page.locator('[data-cy="homeBoardTile"] [data-cy="homeBoardBucket"]')
		await expect(legend).toHaveText(['Backlog 1', 'In progress 0'])
	})

	test('Matches favorite board bucket labels to segment colors in both themes', async ({
		authenticatedPage: page,
		apiContext,
		userToken,
	}) => {
		const {project, view, backlog, inProgress, cancelled} = await seedKanban(apiContext, userToken)
		const updatedView = await apiContext.patch(`/api/v2/projects/${project.id}/views/${view.id}`, {
			headers: {Authorization: `Bearer ${userToken}`, 'Content-Type': 'application/merge-patch+json'},
			data: {done_bucket_id: cancelled.id},
		})
		await expect(updatedView).toBeOK()
		const bucketIds = [backlog.id, inProgress.id, inProgress.id, cancelled.id, cancelled.id, cancelled.id]
		await TaskFactory.create(bucketIds.length, {project_id: project.id, done: (i: number) => i > 3})
		await TaskBucketFactory.create(bucketIds.length, {
			project_view_id: view.id,
			bucket_id: (i: number) => bucketIds[i - 1],
		})
		await updateUserSettings(apiContext, userToken, {
			frontend_settings: {color_schema: 'auto', home_attention_bucket_ids: [inProgress.id]},
		})
		await page.setViewportSize({width: 1440, height: 900})
		await page.emulateMedia({colorScheme: 'light'})

		await page.goto('/')

		const tile = page.getByTestId('homeBoardTile')
		const labels = tile.getByTestId('homeBoardBucket')
		const segments = tile.locator('.home-board-tile__segment')
		await expect(labels).toHaveText(['Backlog 1', 'In progress 2', 'Cancelled 3'])
		await expect(segments).toHaveCount(3)
		for (const colorScheme of ['light', 'dark'] as const) {
			await page.emulateMedia({colorScheme})
			await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${colorScheme}\\b`))
			const segmentColors = await segments.evaluateAll(elements =>
				elements.map(segment => getComputedStyle(segment).backgroundColor),
			)
			expect(new Set(segmentColors).size, `${colorScheme} segment colors`).toBe(3)
			for (const [i, label] of (await labels.all()).entries()) {
				await expect(segments.nth(i)).toBeVisible()
				await expect(segments.nth(i)).toHaveCSS('flex-grow', String(i + 1))
				await expect(label).toBeVisible()
				const context = `${await label.innerText()} in ${colorScheme} theme`
				await expect(label, `${context} label color`).toHaveCSS('color', segmentColors[i])
				await expect(label.locator('strong'), `${context} count color`).toHaveCSS('color', segmentColors[i])
				const contrast = await label.evaluate(element => {
					// WCAG relative luminance from the browser's computed sRGB colors.
					const luminance = (color: string) => {
						const [red, green, blue] = color.match(/\d+(?:\.\d+)?/g)!.map(channel => {
							const value = Number(channel) / 255
							return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
						})
						return 0.2126 * red + 0.7152 * green + 0.0722 * blue
					}
					const background = luminance(getComputedStyle(element.closest('a')!).backgroundColor)
					const text = luminance(getComputedStyle(element).color)
					return (Math.max(text, background) + 0.05) / (Math.min(text, background) + 0.05)
				})
				expect(contrast, `${context} text contrast`).toBeGreaterThanOrEqual(4.5)
			}
		}
	})

	test('Should open the kanban view when a favorite board tile is clicked', async ({authenticatedPage: page, apiContext, userToken}) => {
		const {project, view} = await seedKanban(apiContext, userToken)

		await page.goto('/')
		await page.locator('[data-cy="homeBoardTile"]').click()

		await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/${view.id}$`))
		await expect(page.locator('.kanban')).toBeVisible()
	})

	test('Should switch to the favorite tasks once a task is starred and skip favorites from hidden buckets', async ({authenticatedPage: page, apiContext, userToken}) => {
		const {project, view, backlog, cancelled} = await seedKanban(apiContext, userToken)
		await seedTaskInBucket(backlog, view, {id: 1, project_id: project.id, title: 'Plain task', due_date: inDays(3)})
		await seedTaskInBucket(cancelled, view, {id: 2, project_id: project.id, title: 'Starred but cancelled'})
		const starred = await apiContext.put('/api/v2/tasks/2', {
			headers: {Authorization: `Bearer ${userToken}`},
			data: {title: 'Starred but cancelled', is_favorite: true},
		})
		expect(starred.ok()).toBeTruthy()
		await updateUserSettings(apiContext, userToken, {frontend_settings: {home_hidden_bucket_ids: [cancelled.id]}})

		await page.goto('/')

		// The only favorite sits in a hidden bucket, so the upcoming deadlines are shown instead.
		await expect(page.locator(upcomingRows)).toHaveCount(1)
		await expect(page.locator(upcomingRows).first()).toContainText('Plain task')
		await expect(page.locator(favoritesSection)).toHaveCount(0)

		const starRequest = page.waitForResponse(response =>
			response.url().includes('/tasks/1') && response.request().method() === 'PATCH',
		)
		await page.locator(upcomingRows).first().locator('.favorite').click()
		await starRequest

		const favorites = page.locator(`${favoritesSection} .task`)
		await expect(favorites).toHaveCount(1)
		await expect(favorites.first()).toContainText('Plain task')
		await expect(page.locator(favoritesSection)).not.toContainText('Starred but cancelled')
	})

	test('Should show tasks with a near due date first in the upcoming deadlines', async ({authenticatedPage: page}) => {
		const {tasks} = await seedTasks(50, new Date(Date.now() - DAY))

		await page.goto('/')

		// Tasks are due every second day starting tomorrow: +1 ... +13 fall into the 14 day window, the next one (+15) does not.
		const rows = page.locator(upcomingRows)
		await expect(rows.first()).toContainText(tasks[0].title)
		await expect(rows).toHaveCount(7)
		for (let index = 0; index < 7; index++) {
			await expect(rows.nth(index)).toContainText(tasks[index].title)
		}
		await expect(page.locator('[data-cy="homeTaskSection"]')).not.toContainText(tasks[20].title)
	})

	test('Should show overdue tasks first and at most 10 rows in the upcoming deadlines', async ({authenticatedPage: page}) => {
		const oldDate = new Date(Date.now() - 14 * DAY)
		const {tasks} = await seedTasks(50, oldDate)

		await page.goto('/')

		const rows = page.locator(upcomingRows)
		await expect(rows).toHaveCount(10)
		for (let index = 0; index < 10; index++) {
			await expect(rows.nth(index)).toContainText(tasks[index].title)
		}
		await expect(rows.first()).toHaveAttribute('data-is-overdue', 'true')
	})

	test('Should localize past and future due dates on the home page', async ({
		authenticatedPage: page,
		apiContext,
		userToken,
	}) => {
		const [project] = await ProjectFactory.create()
		await createDefaultViews(project.id)
		const [overdue] = await TaskFactory.create(1, {
			project_id: project.id,
			due_date: inDays(-24),
		})
		const [future] = await TaskFactory.create(1, {
			id: 2,
			project_id: project.id,
			due_date: inDays(2),
		}, false)
		await updateUserSettings(apiContext, userToken, {language: 'ru-RU'})

		await page.goto('/')

		const rows = page.locator(upcomingRows)
		const overdueRow = rows.filter({hasText: overdue.title})
		await expect(overdueRow).toHaveAttribute('data-is-overdue', 'true')
		await expect(overdueRow.locator('.dueDate time')).toHaveText('Истекло 24 дня назад')
		await expect(rows.filter({hasText: future.title}).locator('.dueDate time')).toHaveText('Истекает через 2 дня')
	})

	test('Should open a task created from the home page', async ({authenticatedPage: page, apiContext, userToken}) => {
		const {project} = await seedTasks(1)
		await updateUserSettings(apiContext, userToken, {
			default_project_id: project.id,
			overdue_tasks_reminders_time: '9:00',
		})
		await page.goto('/')

		const newTaskTitle = 'New Task'
		const addTaskInput = page.locator('.add-task-textarea')
		await expect(addTaskInput).toBeFocused()
		await page.keyboard.type(newTaskTitle)
		const createTaskPromise = page.waitForResponse(response =>
			response.url().includes('/api/v2/projects/') &&
			response.url().includes('/tasks/bulk') &&
			response.request().method() === 'POST',
		)
		await page.keyboard.press('Enter')
		await createTaskPromise

		await expect(page).toHaveURL(/\/tasks\/\d+$/)
		await expect(page.locator('.task-view h1[contenteditable]')).toHaveText(newTaskTitle)
	})

	test('Should show the label filtered task list instead of the dashboard for a labels link', async ({authenticatedPage: page}) => {
		const project = (await ProjectFactory.create())[0]
		await createDefaultViews(project.id)
		const [label] = await LabelFactory.create(1, {title: 'Errands'})
		await TaskFactory.create(2, {
			id: (i: number) => i,
			project_id: project.id,
			title: (i: number) => i === 1 ? 'Labelled task' : 'Unlabelled task',
			due_date: inDays(3),
		})
		await LabelTaskFactory.create(1, {task_id: 1, label_id: label.id}, false)

		await page.goto(`/?labels=${label.id}`)

		await expect(page.locator('[data-cy="showTasks"]')).toContainText('Labelled task')
		await expect(page.locator('[data-cy="showTasks"]')).not.toContainText('Unlabelled task')
		await expect(page.locator('[data-cy="homeDashboard"]')).toHaveCount(0)
	})

	test('Should show the cta buttons for new project when there are no tasks', async ({authenticatedPage: page}) => {
		// The import hint is not gated by the dashboard: a project without tasks is enough for it to show.
		const project = (await ProjectFactory.create())[0]
		await createDefaultViews(project.id)

		await page.goto('/')

		await expect(page.locator('.home.app-content .content')).toContainText('Import your projects and tasks from other services into Vikunja:')
	})

	test('Should not show the cta buttons for new project when there are tasks', async ({authenticatedPage: page}) => {
		await seedTasks()

		await page.goto('/')

		await expect(page.locator('[data-cy="homeTaskSection"]')).toBeVisible()
		await expect(page.locator('.home.app-content .content')).not.toContainText('You can create a new project for your new tasks:')
		await expect(page.locator('.home.app-content .content')).not.toContainText('Or import your projects and tasks from other services into Vikunja:')
	})
})

test.describe('Home page quick add on a tablet', () => {
	test.use({
		hasTouch: true,
		viewport: {
			width: 1024,
			height: 768,
		},
	})

	test('Should only focus the quick-add input after a tap', async ({authenticatedPage: page}) => {
		await page.goto('/')

		const addTaskInput = page.locator('.home-add-task .add-task-textarea')
		await expect(addTaskInput).toBeVisible()
		expect(await page.evaluate(() => window.matchMedia('(pointer: coarse)').matches)).toBe(true)
		await expect(addTaskInput).not.toBeFocused()

		await addTaskInput.tap()
		await expect(addTaskInput).toBeFocused()
	})
})
