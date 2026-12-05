import {readFile} from 'node:fs/promises'
import type {CDPSession} from '@playwright/test'
import {test, expect} from '../../support/fixtures'
import {BucketFactory} from '../../factories/bucket'
import {ProjectFactory} from '../../factories/project'
import {TaskFactory} from '../../factories/task'
import {ProjectViewFactory} from '../../factories/project_view'
import {TaskBucketFactory} from '../../factories/task_buckets'
import {TaskPositionFactory} from '../../factories/task_positions'
import {createTasksWithPriorities, createTasksWithSearch} from '../../support/filterTestHelpers'
import {updateUserSettings} from '../../support/updateUserSettings'

async function createSingleTaskInBucket(count = 1, attrs = {}) {
	const projects = await ProjectFactory.create(1)
	const views = await ProjectViewFactory.create(1, {
		id: 1,
		project_id: projects[0].id,
		view_kind: 3,
		bucket_configuration_mode: 1,
	})
	const buckets = await BucketFactory.create(2, {
		project_view_id: views[0].id,
	})
	const tasks = await TaskFactory.create(count, {
		project_id: projects[0].id,
		...attrs,
	})
	await TaskBucketFactory.create(1, {
		task_id: tasks[0].id,
		bucket_id: buckets[0].id,
		project_view_id: views[0].id,
	})
	return {
		task: tasks[0],
		view: views[0],
		project: projects[0],
	}
}

async function createTaskWithBuckets(buckets, count = 1) {
	const data = await TaskFactory.create(count, {
		project_id: 1,
	})
	for (const t of data) {
		await TaskBucketFactory.create(1, {
			task_id: t.id,
			bucket_id: buckets[0].id,
			project_view_id: buckets[0].project_view_id,
		}, false)
	}

	return data
}

type TouchPoint = {
	x: number,
	y: number,
}

async function moveTouch(cdp: CDPSession, from: TouchPoint, to: TouchPoint) {
	for (let step = 1; step <= 10; step++) {
		await cdp.send('Input.dispatchTouchEvent', {
			type: 'touchMove',
			touchPoints: [{
				x: from.x + (to.x - from.x) * step / 10,
				y: from.y + (to.y - from.y) * step / 10,
			}],
		})
	}
}

test.describe('Project View Kanban', () => {
	let buckets

	test.beforeEach(async ({authenticatedPage: page}) => {
		const projects = await ProjectFactory.create(1)
		await ProjectViewFactory.create(1, {
			id: 4,
			project_id: projects[0].id,
			view_kind: 3,
			bucket_configuration_mode: 1,
		})
		buckets = await BucketFactory.create(2, {
			project_view_id: 4,
		})
	})

	test('Loads card covers only once they scroll into view', async ({authenticatedPage: page, apiContext, userToken}) => {
		const tasks = await createTaskWithBuckets(buckets, 20)
		const image = await readFile('tests/fixtures/image-blue.png')
		const coverIds: number[] = []
		for (const task of tasks) {
			const upload = await apiContext.put(`tasks/${task.id}/attachments`, {
				multipart: {
					files: {
						name: 'cover.png',
						mimeType: 'image/png',
						buffer: image,
					},
				},
				headers: {Authorization: `Bearer ${userToken}`},
			})
			expect(upload.ok()).toBe(true)
			coverIds.push((await upload.json()).success[0].id)
		}
		await TaskFactory.create(tasks.length, {
			cover_image_attachment_id: (i: number) => coverIds[i - 1],
		})

		const coverRequests = new Map<number, number>()
		page.on('request', request => {
			const url = new URL(request.url())
			const taskId = url.pathname.match(/\/api\/v2\/tasks\/(\d+)\/attachments\/\d+\/preview$/)?.[1]
			if (taskId && url.searchParams.get('size') === 'lg') {
				coverRequests.set(Number(taskId), (coverRequests.get(Number(taskId)) ?? 0) + 1)
			}
		})
		const everyCoverOnce = new Map(tasks.map(task => [task.id, 1]))

		await page.setViewportSize({
			width: 1280,
			height: 500,
		})
		await page.goto('/projects/1/4')

		const cards = page.locator('.kanban .bucket .tasks .task')
		await expect(cards).toHaveCount(tasks.length)
		await expect(cards.first().locator('img')).toBeVisible()
		expect(coverRequests.size).toBeGreaterThan(0)
		expect(coverRequests.size).toBeLessThan(tasks.length)

		// Jumping straight to the bottom would skip the cards in between.
		for (let i = 0; i < tasks.length; i++) {
			await cards.nth(i).scrollIntoViewIfNeeded()
			await expect(cards.nth(i).locator('img')).toBeVisible()
		}
		expect(coverRequests).toEqual(everyCoverOnce)
	})

	test('Shows all buckets with their tasks', async ({authenticatedPage: page}) => {
		const data = await createTaskWithBuckets(buckets, 10)
		await page.goto('/projects/1/4')

		await expect(page.locator('.kanban .bucket .title').filter({hasText: buckets[0].title})).toBeVisible()
		await expect(page.locator('.kanban .bucket .title').filter({hasText: buckets[1].title})).toBeVisible()
		await expect(page.locator('.kanban .bucket').first()).toContainText(data[0].title)
	})

	test('Can add a new task from the first bucket header', async ({authenticatedPage: page}) => {
		await createTaskWithBuckets(buckets, 2)
		await page.goto('/projects/1/4')

		const board = page.locator('.kanban')
		const bucket = board.locator('.bucket').first()
		const addTask = bucket.locator('.bucket-header').getByRole('button', {name: 'Add a task', exact: true})
		const input = bucket.getByPlaceholder('Enter the new task title…')
		await expect(board.getByRole('button', {name: /^Add (a|another) task$/})).toHaveCount(1)
		await addTask.focus()
		await addTask.press('Enter')
		await expect(input).toBeFocused()
		await input.press('Escape')
		await expect(input).toHaveCount(0)
		await expect(addTask).toBeFocused()
		await addTask.press('Enter')
		await input.fill('New Task')
		await input.press('Enter')

		// The new card opens as a modal over the board, the way clicking it does
		await expect(page).toHaveURL(/\/tasks\/\d+$/)
		await expect(page.locator('.modal-content .task-view .heading')).toContainText('New Task')
		await expect(bucket.locator('.tasks')).toContainText('New Task')
		await page.reload()
		await expect(page.getByRole('button', {name: 'Priority: High', exact: true})).toBeVisible()
	})

	test('Adds a new task to the bottom of its bucket', async ({authenticatedPage: page}) => {
		const tasks = await createTaskWithBuckets(buckets, 3)
		await TaskPositionFactory.create(tasks.length, {
			task_id: (i: number) => tasks[i - 1].id,
			project_view_id: 4,
			position: (i: number) => [100, 250, 300][i - 1],
		})
		await page.goto('/projects/1/4')

		const bucket = page.locator('.kanban .bucket').filter({hasText: buckets[0].title})
		await bucket.getByRole('button', {name: 'Add a task', exact: true}).click()
		const input = bucket.getByPlaceholder('Enter the new task title…')
		await input.fill('Bottom Task')
		await input.press('Enter')

		// The new card opens as a modal over the board; the board underneath already shows it last
		await expect(page).toHaveURL(/\/tasks\/\d+$/)
		const cards = bucket.locator('.tasks .task')
		await expect(cards).toHaveCount(4)
		await expect(cards.last()).toContainText('Bottom Task')

		// A fresh load of the board keeps it at the bottom
		await page.goto('/projects/1/4')
		await page.reload()
		await expect(cards).toHaveCount(4)
		await expect(cards.last()).toContainText('Bottom Task')
		await expect(cards.first()).toContainText(tasks[0].title)
	})

	test('Can create a new bucket', async ({authenticatedPage: page}) => {
		await page.goto('/projects/1/4')

		await page.locator('.kanban .bucket.new-bucket .button').click()
		await page.locator('.kanban .bucket.new-bucket input.input').fill('New Bucket')
		await page.locator('.kanban .bucket.new-bucket input.input').press('Enter')

		await expect(page.locator('.kanban .bucket .title').filter({hasText: 'New Bucket'})).toBeVisible()
	})

	test('Can set a bucket limit', async ({authenticatedPage: page}) => {
		await page.goto('/projects/1/4')

		const bucketDropdown = page.locator('.kanban .bucket .bucket-header .dropdown.options').first()
		await bucketDropdown.locator('.dropdown-trigger').click()
		await bucketDropdown.locator('.dropdown-menu .dropdown-item').filter({hasText: 'Limit: Not Set'}).click()
		await bucketDropdown.locator('.dropdown-menu .field input.input').fill('3')
		await bucketDropdown.locator('.dropdown-menu .field .control .button').click()

		// Wait for the limit to be saved - the dropdown closes and limit is shown
		await expect(page.locator('.global-notification')).toContainText('Success')
		await expect(page.locator('.kanban .bucket .bucket-header span.limit').first()).toBeVisible()
		await expect(page.locator('.kanban .bucket .bucket-header span.limit').first()).toContainText('/3')
	})

	test('Can rename a bucket', async ({authenticatedPage: page}) => {
		await page.goto('/projects/1/4')

		const titleElement = page.locator('.kanban .bucket .bucket-header .title').first()
		await titleElement.click()
		await titleElement.fill('New Bucket Title')
		await titleElement.press('Enter')
		await expect(titleElement).toContainText('New Bucket Title')
	})

	test('Can delete a bucket', async ({authenticatedPage: page}) => {
		await page.goto('/projects/1/4')

		await page.locator('.kanban .bucket .bucket-header .dropdown.options .dropdown-trigger').first().click()
		await page.locator('.kanban .bucket .bucket-header .dropdown.options .dropdown-menu .dropdown-item').filter({hasText: 'Delete'}).click()
		await expect(page.locator('dialog[open] .modal-content .modal-header')).toContainText('Delete the bucket')
		await page.locator('dialog[open] .modal-content .actions .button').filter({hasText: 'Do it!'}).click()

		await expect(page.locator('.kanban .bucket .title').filter({hasText: buckets[0].title})).not.toBeVisible()
		await expect(page.locator('.kanban .bucket .title').filter({hasText: buckets[1].title})).toBeVisible()
	})

	test('Can drag tasks around', async ({authenticatedPage: page}) => {
		const tasks = await createTaskWithBuckets(buckets, 2)
		await page.goto('/projects/1/4')

		const sourceTask = page.locator('.kanban .bucket .tasks .task').filter({hasText: tasks[0].title}).first()
		const targetBucket = page.locator('.kanban .bucket:nth-child(2) .tasks')
		await sourceTask.dragTo(targetBucket)

		await expect(page.locator('.kanban .bucket:nth-child(2) .tasks')).toContainText(tasks[0].title)
		await expect(page.locator('.kanban .bucket:nth-child(1) .tasks')).not.toContainText(tasks[0].title)
		await page.reload()
		await expect(page.locator('.kanban .bucket:nth-child(2) .tasks')).toContainText(tasks[0].title)
	})

	test.describe('Touch gestures', () => {
		test.use({
			hasTouch: true,
			isMobile: true,
			viewport: {
				width: 390,
				height: 600,
			},
		})

		test('Adds a task to the empty first bucket on a narrow touch screen', async ({authenticatedPage: page}) => {
			await page.setViewportSize({width: 320, height: 600})
			const [existingTask] = await createTaskWithBuckets([buckets[1]])
			await page.goto('/projects/1/4')

			const board = page.locator('.kanban')
			const bucket = board.locator('.bucket').first()
			const header = bucket.locator('.bucket-header')
			const addTask = header.getByRole('button', {name: 'Add a task', exact: true})
			const options = header.getByRole('button', {name: 'Bucket options', exact: true})
			await expect(bucket.locator('.task-item')).toHaveCount(0)
			await expect(board.getByRole('button', {name: /^Add (a|another) task$/})).toHaveCount(1)
			await expect(addTask).toBeInViewport({ratio: 1})
			await expect(options).toBeInViewport({ratio: 1})
			expect((await addTask.boundingBox())!.x).toBeLessThan((await options.boundingBox())!.x)

			await addTask.tap()
			const input = bucket.getByPlaceholder('Enter the new task title…')
			await expect(input).toBeFocused()
			await expect(input).toBeInViewport({ratio: 1})
			await input.fill('First task')
			await input.press('Enter')
			await expect(page).toHaveURL(/\/tasks\/\d+$/)

			await page.goto('/projects/1/4')
			await page.reload()
			await expect(bucket.locator('.task-item')).toHaveCount(1)
			await expect(bucket.locator('.task-item')).toContainText('First task')
			await expect(board.locator('.bucket').nth(1).locator('.task-item')).toHaveCount(1)
			await expect(board.locator('.bucket').nth(1).locator('.task-item')).toContainText(existingTask.title)
		})

		test('Keeps scrolling a column after lifting a finger', async ({authenticatedPage: page}) => {
			await createTaskWithBuckets(buckets, 25)
			await page.goto('/projects/1/4')

			const board = page.locator('.kanban')
			const list = board.locator('.bucket .tasks').first()
			const card = list.locator('.task-item').nth(3)
			await expect(card).toBeInViewport()
			await expect(page.locator('.vikunja-loading')).toBeHidden()
			await list.evaluate(el => {
				el.addEventListener('touchend', () => {
					el.dataset.scrollAtRelease = String(el.scrollTop)
				}, {once: true})
			})

			const cdp = await page.context().newCDPSession(page)
			const box = (await card.boundingBox())!
			const start = {
				x: box.x + box.width / 2,
				y: box.y + box.height / 2,
			}
			await cdp.send('Input.dispatchTouchEvent', {
				type: 'touchStart',
				touchPoints: [start],
			})
			await moveTouch(cdp, start, {
				...start,
				y: start.y - 155,
			})
			await cdp.send('Input.dispatchTouchEvent', {
				type: 'touchEnd',
				touchPoints: [],
			})

			await expect(list).toHaveAttribute('data-scroll-at-release', /[1-9]/)
			const scrollAtRelease = Number(await list.getAttribute('data-scroll-at-release'))
			await expect.poll(() => list.evaluate(el => el.scrollTop)).toBeGreaterThan(scrollAtRelease + 25)
			await expect(board).not.toHaveClass(/is-dragging/)
			await expect(page).toHaveURL(/\/projects\/1\/4$/)
		})

		test('Swipes across columns starting on a card', async ({authenticatedPage: page}) => {
			await createTaskWithBuckets(buckets, 15)
			await page.goto('/projects/1/4')

			const board = page.locator('.kanban')
			const card = board.locator('.task-item').first()
			await expect(card).toBeInViewport()
			await expect(page.locator('.vikunja-loading')).toBeHidden()
			const box = (await card.boundingBox())!
			const start = {
				x: box.x + box.width * 0.85,
				y: box.y + box.height / 2,
			}
			const cdp = await page.context().newCDPSession(page)
			await cdp.send('Input.dispatchTouchEvent', {
				type: 'touchStart',
				touchPoints: [start],
			})
			await moveTouch(cdp, start, {
				...start,
				x: start.x - 220,
			})
			await cdp.send('Input.dispatchTouchEvent', {
				type: 'touchEnd',
				touchPoints: [],
			})
			await expect.poll(() => board.evaluate(el => el.scrollLeft)).toBeGreaterThan(100)
			await expect(board).not.toHaveClass(/is-dragging/)
			await expect(page).toHaveURL(/\/projects\/1\/4$/)
		})

		test('A held card follows the finger and drops into another column', async ({authenticatedPage: page}) => {
			await page.setViewportSize({
				width: 820,
				height: 680,
			})
			const [task] = await createTaskWithBuckets(buckets)
			await page.goto('/projects/1/4')

			const board = page.locator('.kanban')
			const card = board.locator(`[data-task-id="${task.id}"]`).first()
			await expect(card).toBeInViewport()
			await card.tap()
			await expect(page).toHaveURL(new RegExp(`/tasks/${task.id}$`))
			await page.goto('/projects/1/4')
			await expect(card).toBeInViewport()
			await expect(page.locator('.vikunja-loading')).toBeHidden()

			const target = board.locator('.bucket:nth-child(2) .tasks')
			const sourceBox = (await card.boundingBox())!
			const targetBox = (await target.boundingBox())!
			const start = {
				x: sourceBox.x + sourceBox.width / 2,
				y: sourceBox.y + sourceBox.height / 2,
			}
			const end = {
				x: targetBox.x + targetBox.width / 2,
				y: targetBox.y + 10,
			}
			const midpoint = {
				x: (start.x + end.x) / 2,
				y: start.y + 60,
			}
			const preview = page.locator(`.task-dragging[data-task-id="${task.id}"]`)
			const placeholder = board.locator(`.ghost[data-task-id="${task.id}"]`)
			const expectPreviewAt = async ({x, y}: TouchPoint) => {
				await expect.poll(async () => {
					const box = (await preview.boundingBox())!
					return Math.max(
						Math.abs(box.x + sourceBox.width / 2 - x),
						Math.abs(box.y + sourceBox.height / 2 - y),
					)
				}).toBeLessThanOrEqual(2)
			}
			const cdp = await page.context().newCDPSession(page)
			await cdp.send('Input.dispatchTouchEvent', {
				type: 'touchStart',
				touchPoints: [start],
			})
			// Sortable marks the card as chosen after the long-press delay.
			await expect(card).toHaveClass(/sortable-chosen/)
			await moveTouch(cdp, start, midpoint)
			await expect(board).toHaveClass(/is-dragging/)
			await expect(preview).toHaveCSS('transition-duration', '0s')
			expect(await preview.evaluate(el => el.parentElement === document.body)).toBe(true)
			await expect(preview.locator('.kanban-card')).toHaveCSS('opacity', '1')
			await expect(placeholder.locator('.kanban-card')).toHaveCSS('opacity', '0')
			await expectPreviewAt(midpoint)
			await moveTouch(cdp, midpoint, end)
			await expectPreviewAt(end)
			const move = page.waitForResponse(response =>
				response.request().method() === 'PUT'
				&& new URL(response.url()).pathname.endsWith(`/views/4/buckets/${buckets[1].id}/tasks`),
			)
			await cdp.send('Input.dispatchTouchEvent', {
				type: 'touchEnd',
				touchPoints: [],
			})

			expect((await move).ok()).toBe(true)
			await expect(target).toContainText(task.title)
			await expect(board).not.toHaveClass(/is-dragging/)
			await expect(preview).toHaveCount(0)
			await expect(placeholder).toHaveCount(0)
			await page.reload()
			await expect(target).toContainText(task.title)
		})
	})

	test('Expands a collapsed bucket while dragging a task over it', async ({authenticatedPage: page}) => {
		const tasks = await createTaskWithBuckets(buckets)
		await page.goto('/projects/1/4')

		const targetBucket = page.locator(`.kanban .bucket[data-bucket-id="${buckets[1].id}"]`)
		await targetBucket.locator('.bucket-header .dropdown.options .dropdown-trigger').click()
		await targetBucket.locator('.bucket-header .dropdown-item').filter({hasText: 'Collapse'}).click()
		await expect(targetBucket).toHaveClass(/is-collapsed/)

		await page.locator('.kanban .bucket .tasks .task').filter({hasText: tasks[0].title}).first().hover()
		await page.mouse.down()
		const headerBox = await targetBucket.locator('.bucket-header').boundingBox()
		await page.mouse.move(headerBox!.x + headerBox!.width / 2, headerBox!.y + headerBox!.height / 2, {steps: 10})
		await expect(targetBucket).not.toHaveClass(/is-collapsed/)

		const targetBox = await targetBucket.locator('.tasks').boundingBox()
		await page.mouse.move(targetBox!.x + targetBox!.width / 2, targetBox!.y + 10, {steps: 10})
		await page.mouse.up()

		await expect(targetBucket.locator('.tasks')).toContainText(tasks[0].title)
		await page.reload()
		await expect(page.locator('.kanban .bucket:nth-child(2) .tasks')).toContainText(tasks[0].title)
	})

	test('Scrolls the board while dragging a task to a bucket off screen', async ({authenticatedPage: page}) => {
		const moreBuckets = await BucketFactory.create(6, {
			id: (i: number) => buckets.length + i,
			project_view_id: 4,
		}, false)
		const lastBucket = moreBuckets[moreBuckets.length - 1]
		const tasks = await createTaskWithBuckets(buckets)
		await page.goto('/projects/1/4')

		const board = page.locator('.kanban')
		const boardBox = await board.boundingBox()
		const nearRightEdge = {x: boardBox!.x + boardBox!.width - 60, y: boardBox!.y + boardBox!.height / 2}

		await page.locator('.kanban .bucket .tasks .task').filter({hasText: tasks[0].title}).first().hover()
		await page.mouse.down()
		await page.mouse.move(nearRightEdge.x, nearRightEdge.y, {steps: 20})
		await expect.poll(async () => {
			// Native drag only fires dragover while the pointer moves.
			await page.mouse.move(nearRightEdge.x + 1, nearRightEdge.y)
			await page.mouse.move(nearRightEdge.x, nearRightEdge.y)
			return board.evaluate(el => el.scrollLeft + el.clientWidth >= el.scrollWidth - 1)
		}, {timeout: 10000}).toBe(true)

		const lastBucketTasks = page.locator(`.kanban .bucket[data-bucket-id="${lastBucket.id}"] .tasks`)
		const targetBox = await lastBucketTasks.boundingBox()
		await page.mouse.move(targetBox!.x + targetBox!.width / 2, targetBox!.y + 10, {steps: 10})
		await page.mouse.up()

		await expect(lastBucketTasks).toContainText(tasks[0].title)
		await page.reload()
		await expect(page.locator(`.kanban .bucket[data-bucket-id="${lastBucket.id}"] .tasks`)).toContainText(tasks[0].title)
	})

	test('Recurring task dropped on done bucket moves back to the default bucket', async ({authenticatedPage: page}) => {
		// Reproduces https://github.com/go-vikunja/vikunja/issues/2618
		const projects = await ProjectFactory.create(1)
		await ProjectViewFactory.create(1, {
			id: 10,
			project_id: projects[0].id,
			view_kind: 3,
			bucket_configuration_mode: 1,
			done_bucket_id: 2,
		})
		const localBuckets = await BucketFactory.create(2, {
			id: '{increment}',
			project_view_id: 10,
		})

		const tomorrow = new Date()
		tomorrow.setDate(tomorrow.getDate() + 1)
		const tasks = await TaskFactory.create(1, {
			id: 100,
			project_id: projects[0].id,
			title: 'Recurring Task',
			repeat_after: 604800,
			repeat_mode: 2,
			due_date: tomorrow.toISOString(),
		})
		await TaskBucketFactory.create(1, {
			task_id: tasks[0].id,
			bucket_id: localBuckets[0].id,
			project_view_id: 10,
		})

		await page.goto(`/projects/${projects[0].id}/10`)

		const sourceTask = page.locator('.kanban .bucket .tasks .task').filter({hasText: tasks[0].title}).first()
		const doneBucket = page.locator('.kanban .bucket:nth-child(2) .tasks')
		await sourceTask.dragTo(doneBucket)

		// After the drop, the backend's recurrence redirect must be honored in the UI:
		// the card appears back in the first (default/backlog) bucket with no refresh.
		await expect(page.locator('.kanban .bucket:nth-child(1) .tasks')).toContainText(tasks[0].title)
		await expect(page.locator('.kanban .bucket:nth-child(2) .tasks')).not.toContainText(tasks[0].title)
	})

	test('Shows an icon-only priority badge on a completed task and none for priority 0', async ({authenticatedPage: page}) => {
		const tasks = await TaskFactory.create(2, {
			id: '{increment}',
			project_id: 1,
			title: (i: number) => `Badge task ${i}`,
			priority: (i: number) => i === 1 ? 5 : 0,
			done: (i: number) => i === 1,
		})
		for (const t of tasks) {
			await TaskBucketFactory.create(1, {
				task_id: t.id,
				bucket_id: buckets[0].id,
				project_view_id: buckets[0].project_view_id,
			}, false)
		}
		await page.goto('/projects/1/4')

		const withPriority = page.locator('.kanban .bucket .tasks .task').filter({hasText: 'Badge task 1'})
		await expect(withPriority.locator('.priority-label[aria-label="Priority: DO NOW"]')).toBeVisible()
		await expect(withPriority.locator('.priority-label__text')).toHaveCount(0)
		const unset = page.locator('.kanban .bucket .tasks .task').filter({hasText: 'Badge task 2'})
		await expect(unset).toBeVisible()
		await expect(unset.locator('.priority-label')).toHaveCount(0)
	})

	test('Should navigate to the task when the task card is clicked', async ({authenticatedPage: page}) => {
		const tasks = await createTaskWithBuckets(buckets, 5)
		await page.goto('/projects/1/4')

		await expect(page.locator('.kanban .bucket .tasks .task').filter({hasText: tasks[0].title})).toBeVisible()
		await page.locator('.kanban .bucket .tasks .task').filter({hasText: tasks[0].title}).click()

		await expect(page).toHaveURL(new RegExp(`/tasks/${tasks[0].id}`), {timeout: 1000})
	})

	test('Should mark a task done when ctrl-clicking its card', async ({authenticatedPage: page, apiContext, userToken}) => {
		const [task] = await createTaskWithBuckets(buckets, 1)
		await page.goto('/projects/1/4')

		const card = page.locator('.kanban .bucket .tasks .task').filter({hasText: task.title}).first()
		await expect(card).toBeVisible()

		const update = page.waitForResponse(r =>
			new URL(r.url()).pathname.endsWith(`/tasks/${task.id}`) && r.request().method() === 'PATCH',
		)
		// The title link stops ctrl-click propagation, so click the card body.
		await card.locator('.task-id').click({modifiers: ['ControlOrMeta']})
		expect((await update).ok()).toBeTruthy()

		await expect(card.locator('.kanban-card__done')).toBeVisible()
		await expect(page).toHaveURL(/\/projects\/1\/4/)

		const stored = await apiContext.get(`tasks/${task.id}`, {
			headers: {Authorization: `Bearer ${userToken}`},
		})
		expect(stored.ok()).toBe(true)
		expect((await stored.json()).done).toBe(true)
	})

	test('Keeps a newly completed card at the top of the done bucket', async ({authenticatedPage: page, apiContext, userToken}) => {
		const headers = {Authorization: `Bearer ${userToken}`}
		const [project] = await ProjectFactory.create(1)
		const [view] = await ProjectViewFactory.create(1, {
			id: 20,
			project_id: project.id,
			view_kind: 3,
			bucket_configuration_mode: 1,
			done_bucket_id: 2,
		})
		const localBuckets = await BucketFactory.create(2, {
			id: '{increment}',
			project_view_id: view.id,
		})
		const [task, previous] = await TaskFactory.create(2, {
			id: (i: number) => 99 + i,
			project_id: project.id,
			title: (i: number) => i === 1 ? 'Newly completed' : 'Previously completed',
			done: (i: number) => i === 2,
			priority: (i: number) => i === 1 ? 2 : 5,
		})
		await TaskBucketFactory.create(2, {
			task_id: (i: number) => [task.id, previous.id][i - 1],
			bucket_id: (i: number) => localBuckets[i - 1].id,
			project_view_id: view.id,
		})
		await TaskPositionFactory.create(2, {
			task_id: (i: number) => [task.id, previous.id][i - 1],
			project_view_id: view.id,
			position: (i: number) => i === 1 ? 300 : 100,
		})

		await page.goto(`/projects/${project.id}/${view.id}`)

		const sourceBucket = page.locator('.kanban .bucket:nth-child(1) .tasks')
		const doneBucket = page.locator('.kanban .bucket:nth-child(2) .tasks')
		const doneCards = doneBucket.locator('.kanban-card__title-link')
		const expectedTitles = [task.title, previous.title]
		const card = page.locator('.kanban .bucket .tasks .task').filter({hasText: task.title}).first()
		await expect(card).toBeVisible()
		await expect(sourceBucket).toContainText(task.title)

		const update = page.waitForResponse(r =>
			new URL(r.url()).pathname.endsWith(`/tasks/${task.id}`) && r.request().method() === 'PATCH',
		)
		// The title link stops ctrl-click propagation, so click the card body.
		await card.locator('.task-id').click({modifiers: ['ControlOrMeta']})
		const completion = await update
		expect(completion.ok()).toBeTruthy()
		const {positions} = await completion.json()

		await expect(doneCards).toHaveText(expectedTitles)
		await expect(sourceBucket).not.toContainText(task.title)

		await page.reload()
		await expect(doneCards).toHaveText(expectedTitles)
		await expect(sourceBucket).not.toContainText(task.title)

		const stored = await apiContext.get(`tasks/${task.id}`, {headers})
		expect(stored.ok()).toBe(true)
		expect((await stored.json()).done).toBe(true)

		const board = await apiContext.get(`/api/v2/projects/${project.id}/views/${view.id}/buckets/tasks`, {headers})
		expect(board.ok()).toBeTruthy()
		const holdingBucket = (await board.json()).items
			.find(bucket => (bucket.tasks ?? []).some(item => item.id === task.id))
		expect(holdingBucket?.id).toBe(localBuckets[1].id)
		expect(holdingBucket?.tasks).toMatchObject([{id: task.id}, {id: previous.id}])
		expect(positions).toContainEqual({
			task_id: task.id,
			project_view_id: view.id,
			position: holdingBucket?.tasks[0].position,
		})
	})

	test('Should remove a task from the kanban board when moving it to another project', async ({authenticatedPage: page}) => {
		const projects = await ProjectFactory.create(2)
		const views = await ProjectViewFactory.create(2, {
			project_id: '{increment}',
			view_kind: 3,
			bucket_configuration_mode: 1,
		})
		await BucketFactory.create(2)
		const tasks = await TaskFactory.create(5, {
			id: '{increment}',
			project_id: 1,
		})
		await TaskBucketFactory.create(5, {
			project_view_id: 1,
		})
		const task = tasks[0]
		await page.goto('/projects/1/' + views[0].id)

		await expect(page.locator('.kanban .bucket .tasks .task').filter({hasText: task.title})).toBeVisible()
		await page.locator('.kanban .bucket .tasks .task').filter({hasText: task.title}).click()

		await page.locator('.task-view .action-buttons .button', {timeout: 3000}).filter({hasText: /^Move$/}).click()
		const multiselectInput = page.locator('.task-view .content.details .field .multiselect.control .input-wrapper input')
		await expect(multiselectInput).toBeVisible({timeout: 5000})
		await multiselectInput.click()
		await multiselectInput.pressSequentially(projects[1].title)
		// Wait for search results to appear before clicking
		const searchResults = page.locator('.task-view .content.details .field .multiselect.control .search-results')
		await searchResults.waitFor({state: 'visible'})
		await searchResults.locator('> *').first().click()

		await expect(page.locator('.global-notification')).toContainText('Success', {timeout: 1000})
		await page.goBack()
		const bucketCount = await page.locator('.kanban .bucket').count()
		for (let i = 0; i < bucketCount; i++) {
			await expect(page.locator('.kanban .bucket').nth(i)).not.toContainText(task.title)
		}
	})

	test('Shows a button to filter the kanban board', async ({authenticatedPage: page}) => {
		await page.goto('/projects/1/4')

		await expect(page.locator('.project-kanban .filter-container .base-button')).toBeVisible()
	})

	for (const useFallback of [false, true]) {
		test(`Copies a standalone task link using the task number (${useFallback ? 'keyboard fallback' : 'click'})`, async ({
			authenticatedPage: page,
		}) => {
			const {task, view, project} = await createSingleTaskInBucket(1, {
				id: 42,
				index: 7,
			})
			await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
			await page.goto(`/projects/${project.id}/${view.id}`)
			await page.locator('.kanban .task').filter({hasText: task.title}).click()

			const dialog = page.getByRole('dialog', {name: 'Task detail'})
			const copyLink = dialog.getByRole('button', {name: /Copy task link/})
			await expect(copyLink).toHaveText(`#${task.index}`)
			if (useFallback) {
				await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {configurable: true, value: undefined}))
				await dialog.getByRole('heading', {name: 'Title'}).focus()
				await page.keyboard.press('Shift+Tab')
				await expect(copyLink).toBeFocused()
				await page.keyboard.press('Enter')
			} else {
				await copyLink.click()
			}
			await expect(dialog.getByRole('status').getByText('Task link copied', {exact: true})).toBeVisible()
			await expect(copyLink).toBeFocused()
			if (useFallback) {
				await page.evaluate(() => Reflect.deleteProperty(navigator, 'clipboard'))
			}

			const copiedUrl = await page.evaluate(() => navigator.clipboard.readText())
			expect(copiedUrl).toBe(`${new URL(page.url()).origin}/tasks/${task.id}`)
			const standalonePage = await page.context().newPage()
			await standalonePage.goto(copiedUrl)
			await expect(standalonePage.getByRole('button', {name: 'Back to project'})).toBeVisible()
			await expect(standalonePage.getByRole('heading', {name: 'Title'})).toHaveText(task.title)
			await expect(standalonePage.getByRole('dialog', {name: 'Task detail'})).toHaveCount(0)
		})
	}

	test('Should remove a task from the board when deleting it', async ({
		authenticatedPage: page,
		apiContext,
		userToken,
	}) => {
		const {task, view} = await createSingleTaskInBucket(5)
		await page.goto(`/projects/1/${view.id}`)

		await expect(page.locator('.kanban .bucket .tasks .task').filter({hasText: task.title})).toBeVisible()
		await page.locator('.kanban .bucket .tasks .task').filter({hasText: task.title}).click()
		await expect(page.locator('.task-view .action-buttons .button').filter({hasText: 'Delete'})).toBeVisible()
		await page.locator('.task-view .action-buttons .button').filter({hasText: 'Delete'}).click()

		await expect(page.locator('.global-notification')).toContainText('The task has been moved to the trash.')

		await page.goBack()
		const bucketCount = await page.locator('.kanban .bucket').count()
		for (let i = 0; i < bucketCount; i++) {
			await expect(page.locator('.kanban .bucket').nth(i)).not.toContainText(task.title)
		}

		const stored = await apiContext.get(`tasks/${task.id}`, {headers: {Authorization: `Bearer ${userToken}`}})
		expect(stored.status()).toBe(404)
		expect((await stored.json()).code).toBe(4040)
	})

	test('Undo after deleting a task puts its card back on the board', async ({
		authenticatedPage: page,
		apiContext,
		userToken,
	}) => {
		const {task, view} = await createSingleTaskInBucket()
		await page.goto(`/projects/1/${view.id}`)

		const card = page.locator('.kanban .bucket .tasks .task').filter({hasText: task.title})
		await card.click()
		await page.locator('.task-view .action-buttons .button').filter({hasText: 'Delete'}).click()
		await expect(page).toHaveURL(new RegExp(`/projects/1/${view.id}$`))
		await expect(page.locator('.kanban .bucket:nth-child(1) .tasks')).toBeVisible()
		await expect(card).toHaveCount(0)

		const toast = page.locator('.global-notification').filter({hasText: 'moved to the trash'})
		await toast.getByRole('button', {name: 'Undo'}).click()

		await expect(page.locator('.kanban .bucket:nth-child(1) .tasks')).toContainText(task.title)
		const stored = await apiContext.get(`tasks/${task.id}`, {headers: {Authorization: `Bearer ${userToken}`}})
		expect(stored.status()).toBe(200)
	})

	test('Should show a task description icon if the task has a description', async ({authenticatedPage: page}) => {
		const {task, view} = await createSingleTaskInBucket(1, {
			description: 'Lorem Ipsum',
		})
		const loadTasksPromise = page.waitForResponse(response =>
			response.url().includes('/projects/1/views/') && response.url().includes('/tasks'),
		)

		await page.goto(`/projects/${task.project_id}/${view.id}`)
		await loadTasksPromise

		await expect(page.locator('.bucket .tasks .task .footer .icon svg')).toBeVisible()
	})

	test('Should not show a task description icon if the task has an empty description', async ({authenticatedPage: page}) => {
		const {task, view} = await createSingleTaskInBucket(1, {
			description: '',
		})
		const loadTasksPromise = page.waitForResponse(response =>
			response.url().includes('/projects/1/views/') && response.url().includes('/tasks'),
		)

		await page.goto(`/projects/${task.project_id}/${view.id}`)
		await loadTasksPromise

		await expect(page.locator('.bucket .tasks .task .footer .icon svg')).not.toBeVisible()
	})

	test('Should not show a task description icon if the task has a description containing only an empty p tag', async ({authenticatedPage: page}) => {
		const {task, view} = await createSingleTaskInBucket(1, {
			description: '<p></p>',
		})
		const loadTasksPromise = page.waitForResponse(response =>
			response.url().includes('/projects/1/views/') && response.url().includes('/tasks'),
		)

		await page.goto(`/projects/${task.project_id}/${view.id}`)
		await loadTasksPromise

		await expect(page.locator('.bucket .tasks .task .footer .icon svg')).not.toBeVisible()
	})

	test('Should respect filter query parameter from URL', async ({authenticatedPage: page}) => {
		// Create buckets first
		const projects = await ProjectFactory.create(1)
		const views = await ProjectViewFactory.create(1, {
			id: 4,
			project_id: 1,
			view_kind: 3,
			bucket_configuration_mode: 1,
		})
		const buckets = await BucketFactory.create(2, {
			project_view_id: 4,
		})

		const {highPriorityTasks, lowPriorityTasks} = await createTasksWithPriorities(buckets)

		await page.goto('/projects/1/4?filter=priority%20>=%204')

		await expect(page).toHaveURL(/filter=priority/)

		// Wait for tasks to load and verify high priority tasks are visible
		await expect(page.locator('.kanban')).toContainText(highPriorityTasks[0].title, {timeout: 10000})
		await expect(page.locator('.kanban')).toContainText(highPriorityTasks[1].title)

		// Verify low priority tasks are not visible
		await expect(page.locator('.kanban')).not.toContainText(lowPriorityTasks[0].title)
		await expect(page.locator('.kanban')).not.toContainText(lowPriorityTasks[1].title)
	})

	test('Should respect search query parameter from URL', async ({authenticatedPage: page}) => {
		// Create buckets first
		const projects = await ProjectFactory.create(1)
		const views = await ProjectViewFactory.create(1, {
			id: 4,
			project_id: 1,
			view_kind: 3,
			bucket_configuration_mode: 1,
		})
		const buckets = await BucketFactory.create(2, {
			project_view_id: 4,
		})

		const {searchableTask} = await createTasksWithSearch(buckets)

		await page.goto('/projects/1/4?s=meeting')

		await expect(page).toHaveURL(/s=meeting/)

		// Wait for search results to load and verify searchable task is visible
		await expect(page.locator('.kanban')).toContainText(searchableTask.title, {timeout: 10000})

		await expect(page.locator('.kanban .task')).toHaveCount(1)
	})

	test('Should not show task count by default when bucket has no limit', async ({authenticatedPage: page}) => {
		await createTaskWithBuckets(buckets, 5)
		await page.goto('/projects/1/4')

		// Wait for buckets to load
		await expect(page.locator('.kanban .bucket .title').filter({hasText: buckets[0].title})).toBeVisible()

		// Verify the task count span is not visible when no limit is set
		await expect(page.locator('.kanban .bucket .bucket-header span.limit').first()).not.toBeVisible()
	})

	test('Should show task count when alwaysShowBucketTaskCount setting is enabled', async ({authenticatedPage: page, apiContext, userToken}) => {
		await createTaskWithBuckets(buckets, 5)

		// Enable the alwaysShowBucketTaskCount setting
		await updateUserSettings(apiContext, userToken, {
			frontend_settings: {
				always_show_bucket_task_count: true,
			},
		})

		await page.goto('/projects/1/4')

		// Wait for buckets to load
		await expect(page.locator('.kanban .bucket .title').filter({hasText: buckets[0].title})).toBeVisible()

		// Verify the task count is shown (without limit, just the count)
		const limitSpan = page.locator('.kanban .bucket .bucket-header span.limit').first()
		await expect(limitSpan).toBeVisible()
		// Should show just the count (5) without a limit
		await expect(limitSpan).toContainText('5')
		// Should not contain a slash (no limit set)
		await expect(limitSpan).not.toContainText('/')
	})

	test('Should show count/limit format when bucket has a limit set', async ({authenticatedPage: page}) => {
		// Create tasks in the bucket
		await createTaskWithBuckets(buckets, 2)
		await page.goto('/projects/1/4')

		// Set a bucket limit
		const bucketDropdown = page.locator('.kanban .bucket .bucket-header .dropdown.options').first()
		await bucketDropdown.locator('.dropdown-trigger').click()
		await bucketDropdown.locator('.dropdown-menu .dropdown-item').filter({hasText: 'Limit: Not Set'}).click()
		await bucketDropdown.locator('.dropdown-menu .field input.input').fill('10')
		await bucketDropdown.locator('.dropdown-menu .field .control .button').click()

		// Wait for the limit to be saved
		await expect(page.locator('.global-notification')).toContainText('Success')

		// Verify the count/limit format is shown (2/10)
		const limitSpan = page.locator('.kanban .bucket .bucket-header span.limit').first()
		await expect(limitSpan).toBeVisible()
		await expect(limitSpan).toContainText('2/10')
	})

	test('Should mark overdue cards with an icon, not only by color', async ({authenticatedPage: page}) => {
		const [task] = await TaskFactory.create(1, {
			project_id: 1,
			due_date: new Date(Date.now() - 3 * 86_400_000).toISOString(),
		})
		await TaskBucketFactory.create(1, {
			task_id: task.id,
			bucket_id: buckets[0].id,
			project_view_id: buckets[0].project_view_id,
		})
		await page.goto('/projects/1/4')

		const dueDate = page.locator('.kanban .kanban-card').filter({hasText: task.title}).locator('.due-date')
		await expect(dueDate.locator('.overdue-indicator svg')).toBeVisible()
		await expect(dueDate.locator('.overdue-indicator')).toContainText('Overdue')
	})

	test('Should mark a full bucket with an icon, not only by color', async ({authenticatedPage: page}) => {
		await createTaskWithBuckets(buckets, 2)
		await page.goto('/projects/1/4')

		const bucketDropdown = page.locator('.kanban .bucket .bucket-header .dropdown.options').first()
		await bucketDropdown.locator('.dropdown-trigger').click()
		await bucketDropdown.locator('.dropdown-menu .dropdown-item').filter({hasText: 'Limit: Not Set'}).click()
		await bucketDropdown.locator('.dropdown-menu .field input.input').fill('2')
		await bucketDropdown.locator('.dropdown-menu .field .control .button').click()
		await expect(page.locator('.global-notification')).toContainText('Success')

		const limitSpan = page.locator('.kanban .bucket .bucket-header span.limit').first()
		await expect(limitSpan).toContainText('2/2')
		await expect(limitSpan.locator('svg')).toBeVisible()
		await expect(limitSpan).toContainText('Limit reached')
		await expect(page.locator('.kanban').getByRole('button', {name: 'Add a task', exact: true})).toBeDisabled()
	})

	test('Shows a sleep badge instead of the due date until the start date has come', async ({authenticatedPage: page}) => {
		const day = 86_400_000
		const sleeping = {
			id: 1,
			title: 'Sleeping card',
			start_date: new Date(Date.now() + 5 * day),
			due_date: new Date(Date.now() + 10 * day),
		}
		const started = {
			id: 2,
			title: 'Started card',
			start_date: new Date(Date.now() - 2 * day),
			due_date: new Date(Date.now() + 3 * day),
		}
		for (const [i, card] of [sleeping, started].entries()) {
			await TaskFactory.create(1, {
				...card,
				project_id: 1,
				start_date: card.start_date.toISOString(),
				due_date: card.due_date.toISOString(),
			}, i === 0)
			await TaskBucketFactory.create(1, {
				task_id: card.id,
				bucket_id: buckets[0].id,
				project_view_id: buckets[0].project_view_id,
			}, i === 0)
		}
		await page.goto('/projects/1/4')

		const sleepingCard = page.locator('.kanban .kanban-card').filter({hasText: sleeping.title})
		await expect(sleepingCard.locator('[data-cy="sleepBadge"]')).toContainText('in 5 days')
		await expect(sleepingCard.locator('.due-date')).toHaveCount(0)

		const startedCard = page.locator('.kanban .kanban-card').filter({hasText: started.title})
		await expect(startedCard.locator('.due-date')).toBeVisible()
		await expect(startedCard.locator('[data-cy="sleepBadge"]')).toHaveCount(0)
	})

	test('Rates the due date by urgency and hides it on a done card', async ({authenticatedPage: page}) => {
		const day = 86_400_000
		const cards = [
			{id: 1, title: 'Due soon card', done: false, due_date: new Date(Date.now() + 10 * day)},
			{id: 2, title: 'Done card', done: true, due_date: new Date(Date.now() + 10 * day)},
		]
		for (const [i, card] of cards.entries()) {
			await TaskFactory.create(1, {
				...card,
				project_id: 1,
				due_date: card.due_date.toISOString(),
			}, i === 0)
			await TaskBucketFactory.create(1, {
				task_id: card.id,
				bucket_id: buckets[0].id,
				project_view_id: buckets[0].project_view_id,
			}, i === 0)
		}
		await page.goto('/projects/1/4')

		const soonCard = page.locator('.kanban .kanban-card').filter({hasText: cards[0].title})
		await expect(soonCard.locator('.due-date.is-soon')).toBeVisible()

		const doneCard = page.locator('.kanban .kanban-card').filter({hasText: cards[1].title})
		await expect(doneCard).toBeVisible()
		await expect(doneCard.locator('.due-date')).toHaveCount(0)
	})

	test('Shows the time in the bucket and resets it when the card moves to another bucket', async ({authenticatedPage: page, apiContext, userToken}) => {
		const headers = {Authorization: `Bearer ${userToken}`}
		const [task] = await TaskFactory.create(1, {project_id: 1})
		await TaskBucketFactory.create(1, {
			task_id: task.id,
			bucket_id: buckets[0].id,
			project_view_id: buckets[0].project_view_id,
			entered_at: new Date(Date.now() - 21 * 86_400_000).toISOString(),
		})
		await page.goto('/projects/1/4')

		const timeInBucket = page.locator('.kanban .kanban-card').filter({hasText: task.title}).locator('.time-in-bucket')
		await expect(timeInBucket).toContainText('3 wks')

		await page.locator('.kanban .bucket .tasks .task').filter({hasText: task.title}).first()
			.dragTo(page.locator('.kanban .bucket:nth-child(2) .tasks'))
		await expect(page.locator('.kanban .bucket:nth-child(2) .tasks')).toContainText(task.title)
		await expect(timeInBucket).toContainText('1 min')

		await page.reload()
		await expect(page.locator('.kanban .bucket:nth-child(2) .tasks')).toContainText(task.title)
		await expect(timeInBucket).toContainText('1 min')

		const board = await apiContext.get('/api/v2/projects/1/views/4/buckets/tasks', {headers})
		expect(board.ok()).toBeTruthy()
		const stored = (await board.json()).items
			.flatMap(bucket => bucket.tasks ?? [])
			.find(item => item.id === task.id)
		expect(Date.now() - new Date(stored.bucket_entered_at).getTime()).toBeLessThan(5 * 60_000)
	})

	test.describe('Home page marks', () => {
		const attentionItem = (bucket) => bucket.locator('.bucket-header .dropdown-item').filter({hasText: 'Show on home'})
		const hiddenItem = (bucket) => bucket.locator('.bucket-header .dropdown-item').filter({hasText: 'Hide from home'})

		async function openMenu(bucket) {
			await bucket.locator('.bucket-header .dropdown.options .dropdown-trigger').click()
		}

		async function toggle(page, bucket, item) {
			await openMenu(bucket)
			const saved = page.waitForResponse(response => response.url().includes('/user/settings') && response.request().method() !== 'GET')
			await item(bucket).click()
			await saved
		}

		async function storedMarks(apiContext, userToken) {
			const user = await (await apiContext.get('user', {headers: {Authorization: `Bearer ${userToken}`}})).json()
			return {
				attention: user.settings.frontend_settings.home_attention_bucket_ids,
				hidden: user.settings.frontend_settings.home_hidden_bucket_ids,
			}
		}

		test('Marks a bucket for the home page, switches the mark and keeps it after reload', async ({authenticatedPage: page, apiContext, userToken}) => {
			await page.goto('/projects/1/4')
			const bucket = page.locator('.kanban .bucket').first()
			await expect(bucket.locator('.title')).toContainText(buckets[0].title)

			await openMenu(bucket)
			await expect(attentionItem(bucket)).toBeVisible()
			await expect(hiddenItem(bucket)).toBeVisible()
			await page.keyboard.press('Escape')

			await toggle(page, bucket, attentionItem)
			await openMenu(bucket)
			await expect(attentionItem(bucket).locator('.icon')).toHaveClass(/has-text-primary/)
			await expect(hiddenItem(bucket).locator('.icon')).not.toHaveClass(/has-text-danger/)
			expect(await storedMarks(apiContext, userToken)).toEqual({attention: [buckets[0].id], hidden: []})
			await page.keyboard.press('Escape')

			await toggle(page, bucket, hiddenItem)
			await openMenu(bucket)
			await expect(hiddenItem(bucket).locator('.icon')).toHaveClass(/has-text-danger/)
			await expect(attentionItem(bucket).locator('.icon')).not.toHaveClass(/has-text-primary/)
			expect(await storedMarks(apiContext, userToken)).toEqual({attention: [], hidden: [buckets[0].id]})

			await page.reload()
			await openMenu(page.locator('.kanban .bucket').first())
			await expect(hiddenItem(page.locator('.kanban .bucket').first()).locator('.icon')).toHaveClass(/has-text-danger/)
		})
	})
})
