import {test, expect} from '../../support/fixtures'
import {BucketFactory} from '../../factories/bucket'
import {ProjectFactory} from '../../factories/project'
import {TaskFactory} from '../../factories/task'
import {ProjectViewFactory} from '../../factories/project_view'
import {TaskBucketFactory} from '../../factories/task_buckets'
import {TaskPositionFactory} from '../../factories/task_positions'
import {TaskRelationFactory} from '../../factories/task_relation'
import {TaskAssigneeFactory} from '../../factories/task_assignee'
import {UserFactory} from '../../factories/user'

async function createKanbanTaskInBucket(projectOverrides = {}, bucketOverrides = {}) {
	const projects = await ProjectFactory.create(1, projectOverrides)
	const views = await ProjectViewFactory.create(1, {
		id: 1,
		project_id: projects[0].id,
		view_kind: 3,
		bucket_configuration_mode: 1,
	})
	const buckets = await BucketFactory.create(2, {
		project_view_id: views[0].id,
		...bucketOverrides,
	})
	const tasks = await TaskFactory.create(1, {
		project_id: projects[0].id,
	})
	await TaskBucketFactory.create(1, {
		task_id: tasks[0].id,
		bucket_id: buckets[0].id,
		project_view_id: views[0].id,
	})
	return {
		project: projects[0],
		view: views[0],
		buckets,
		task: tasks[0],
	}
}

test.describe('Task Bucket Select', () => {
	test('Shows the current bucket name when opening a task from a kanban view', async ({authenticatedPage: page}) => {
		const {project, view, buckets, task} = await createKanbanTaskInBucket()

		await page.goto(`/projects/${project.id}/${view.id}`)
		await expect(page.locator('.kanban .bucket .tasks .task').filter({hasText: task.title})).toBeVisible()
		await page.locator('.kanban .bucket .tasks .task').filter({hasText: task.title}).click()
		await expect(page).toHaveURL(new RegExp(`/tasks/${task.id}`))

		await expect(page.locator('.task-view .subtitle')).toContainText(buckets[0].title)
	})

	test('Can change the bucket from the task detail view', async ({authenticatedPage: page}) => {
		const {project, view, buckets, task} = await createKanbanTaskInBucket()

		await page.goto(`/projects/${project.id}/${view.id}`)
		await expect(page.locator('.kanban .bucket .tasks .task').filter({hasText: task.title})).toBeVisible()
		await page.locator('.kanban .bucket .tasks .task').filter({hasText: task.title}).click()
		await expect(page).toHaveURL(new RegExp(`/tasks/${task.id}`))

		// Click the bucket name to open the dropdown
		await page.locator('.task-view .subtitle .bucket-name').click()
		// Select the other bucket
		await page.locator('.task-view .subtitle .dropdown-item').filter({hasText: buckets[1].title}).click()

		await expect(page.locator('.global-notification')).toContainText('Success')
		await expect(page.locator('.task-view .subtitle')).toContainText(buckets[1].title)
	})

	for (const {priorities, order, scenario} of [
		{
			priorities: [3, 3, 2, 3, 4],
			order: [2, 3, 4, 1, 5],
			scenario: 'after the last task with the same priority',
		},
		{
			priorities: [4, 3, 5, 2, 1],
			order: [1, 2, 3, 4, 5],
			scenario: 'before the first lower priority in a manually ordered column',
		},
		{
			priorities: [4, 5, 3, 2, 1],
			order: [2, 1, 3, 4, 5],
			scenario: 'between a blocker and a medium priority task',
		},
		{
			priorities: [0, 5, 3, 2, 1],
			order: [2, 3, 4, 5, 1],
			scenario: 'at the end when its priority is unset and all existing tasks have a priority',
		},
	]) {
		test(`Places a moved task ${scenario} and keeps the order after reload`, async ({authenticatedPage: page}) => {
			const {project, view, buckets} = await createKanbanTaskInBucket()
			const tasks = await TaskFactory.create(5, {
				project_id: project.id,
				title: (i: number) => `Ordered card ${i}`,
				priority: (i: number) => priorities[i - 1],
			})
			await TaskBucketFactory.create(tasks.length, {
				task_id: (i: number) => tasks[i - 1].id,
				bucket_id: (i: number) => buckets[i === 1 ? 0 : 1].id,
				project_view_id: view.id,
			})
			await TaskPositionFactory.create(tasks.length, {
				task_id: (i: number) => tasks[i - 1].id,
				project_view_id: view.id,
				position: (i: number) => [100, 250, 335, 475, 640][i - 1],
			})
			const boardUrl = `/projects/${project.id}/${view.id}`
			await page.goto(boardUrl)
			const targetCards = page.locator(`.kanban .bucket[data-bucket-id="${buckets[1].id}"] .kanban-card__title-link`)
			await expect(targetCards).toHaveText(tasks.slice(1).map(task => task.title))
			await page.locator('.kanban .task').filter({hasText: tasks[0].title}).click()
			await page.locator('.task-view .subtitle .bucket-name').click()
			await page.locator('.task-view .subtitle .dropdown-item').filter({hasText: buckets[1].title}).click()
			await expect(page.locator('.global-notification')).toContainText('Success')
			await page.keyboard.press('Escape')
			await expect(page).toHaveURL(new RegExp(`${boardUrl}$`))

			const expected = order.map(i => tasks[i - 1].title)
			await expect(targetCards).toHaveText(expected)
			await page.reload()
			await expect(targetCards).toHaveText(expected)
		})
	}

	test('Places a moved task before a lower priority task beyond the loaded page', async ({authenticatedPage: page}) => {
		const {project, view, buckets} = await createKanbanTaskInBucket()
		const tasks = await TaskFactory.create(28, {
			project_id: project.id,
			title: (i: number) => `Paginated card ${i}`,
			priority: (i: number) => {
				if (i === 1) return 4
				if (i <= 26) return 5
				return i === 27 ? 3 : 1
			},
		})
		await TaskBucketFactory.create(tasks.length, {
			task_id: (i: number) => tasks[i - 1].id,
			bucket_id: (i: number) => buckets[i === 1 ? 0 : 1].id,
			project_view_id: view.id,
		})
		await TaskPositionFactory.create(tasks.length, {
			task_id: (i: number) => tasks[i - 1].id,
			project_view_id: view.id,
			position: (i: number) => i * 100,
		})
		const boardUrl = `/projects/${project.id}/${view.id}`
		const targetList = page.locator(`.kanban .bucket[data-bucket-id="${buckets[1].id}"] .tasks`)
		const targetCards = targetList.locator('.kanban-card__title-link')
		const firstPageTitles = tasks.slice(1, 26).map(task => task.title)
		await page.goto(boardUrl)
		await expect(targetCards).toHaveText(firstPageTitles)

		await page.locator('.kanban').getByRole('link', {
			name: tasks[0].title,
			exact: true,
		}).click()
		await page.locator('.task-view .subtitle .bucket-name').click()
		await page.locator('.task-view .subtitle .dropdown-item').filter({hasText: buckets[1].title}).click()
		await expect(page.locator('.global-notification')).toContainText('Success')
		await page.keyboard.press('Escape')
		await expect(page).toHaveURL(new RegExp(`${boardUrl}$`))

		await page.reload()
		await expect(targetCards).toHaveText(firstPageTitles)
		await targetList.evaluate(el => {
			el.scrollTop = el.scrollHeight
		})
		await expect(targetCards).toHaveText([
			...firstPageTitles,
			tasks[0].title,
			tasks[26].title,
			tasks[27].title,
		])
	})

	test('Uses the refreshed neighbours in the next drag after positions are rebalanced', async ({authenticatedPage: page}) => {
		const {project, view, buckets} = await createKanbanTaskInBucket()
		const tasks = await TaskFactory.create(5, {
			project_id: project.id,
			title: (i: number) => `Rebalance card ${i}`,
			priority: (i: number) => [4, 1, 5, 2, 5][i - 1],
		})
		await TaskBucketFactory.create(tasks.length, {
			task_id: (i: number) => tasks[i - 1].id,
			bucket_id: (i: number) => buckets[i <= 2 ? 0 : 1].id,
			project_view_id: view.id,
		})
		await TaskPositionFactory.create(tasks.length, {
			task_id: (i: number) => tasks[i - 1].id,
			project_view_id: view.id,
			position: (i: number) => [100, 175, 250, 250.01, 480][i - 1],
		})
		const boardUrl = `/projects/${project.id}/${view.id}`
		await page.goto(boardUrl)
		const source = page.locator(`.kanban .bucket[data-bucket-id="${buckets[0].id}"]`)
		const target = page.locator(`.kanban .bucket[data-bucket-id="${buckets[1].id}"]`)
		const targetTitles = target.locator('.kanban-card__title-link')
		await source.locator('.task').filter({hasText: tasks[0].title}).click()
		await page.locator('.task-view .subtitle .bucket-name').click()
		const move = page.waitForResponse(response =>
			new URL(response.url()).pathname.endsWith(`/buckets/${buckets[1].id}/tasks`)
			&& response.request().method() === 'PUT',
		)
		await page.locator('.task-view .subtitle .dropdown-item').filter({hasText: buckets[1].title}).click()
		const moved = await move
		expect(moved.ok()).toBe(true)
		expect((await moved.json()).task.positions).toContainEqual(expect.objectContaining({rebalanced: true}))
		await expect(page.locator('.global-notification')).toContainText('Success')
		await page.keyboard.press('Escape')
		await expect(page).toHaveURL(new RegExp(`${boardUrl}$`))
		await expect(targetTitles).toHaveText([2, 0, 3, 4].map(i => tasks[i].title))

		const drag = page.waitForResponse(response =>
			new URL(response.url()).pathname.endsWith(`/tasks/${tasks[1].id}/position`)
			&& response.request().method() === 'PUT',
		)
		await source.locator('.task').filter({hasText: tasks[1].title})
			.dragTo(target.locator('.task').filter({hasText: tasks[4].title}), {targetPosition: {x: 20, y: 4}})
		expect((await drag).ok()).toBe(true)
		const expected = [2, 0, 3, 1, 4].map(i => tasks[i].title)
		await expect(targetTitles).toHaveText(expected)
		await page.reload()
		await expect(targetTitles).toHaveText(expected)
	})

	test('Does not show the bucket selector when project has no kanban view', async ({authenticatedPage: page}) => {
		// Truncate leftover data from previous tests
		await BucketFactory.truncate()
		await TaskBucketFactory.truncate()
		await TaskRelationFactory.truncate()

		const projects = await ProjectFactory.create(1)
		// Only create a list view, no kanban view
		const views = await ProjectViewFactory.create(1, {
			id: 1,
			project_id: projects[0].id,
			view_kind: 0,
		})
		const tasks = await TaskFactory.create(1, {
			project_id: projects[0].id,
		})

		await page.goto(`/projects/${projects[0].id}/${views[0].id}`)
		await page.locator('.tasks .task').filter({hasText: tasks[0].title}).click()
		await expect(page).toHaveURL(new RegExp(`/tasks/${tasks[0].id}`))

		await expect(page.locator('.task-view .subtitle .bucket-name')).not.toBeVisible()
	})

	test.describe('Multiple kanban views', () => {
		async function createTaskWithMultipleKanbanViews() {
			// Truncate leftover task relations from previous tests
			await TaskRelationFactory.truncate()

			const projects = await ProjectFactory.create(1)
			const listView = (await ProjectViewFactory.create(1, {
				id: 1,
				project_id: projects[0].id,
				view_kind: 0,
			}))[0]
			const kanbanView1 = (await ProjectViewFactory.create(1, {
				id: 2,
				project_id: projects[0].id,
				view_kind: 3,
				bucket_configuration_mode: 1,
			}, false))[0]
			const kanbanView2 = (await ProjectViewFactory.create(1, {
				id: 3,
				project_id: projects[0].id,
				view_kind: 3,
				bucket_configuration_mode: 1,
			}, false))[0]
			const bucketsView1 = await BucketFactory.create(2, {
				project_view_id: kanbanView1.id,
			})
			const bucketsView2 = await BucketFactory.create(2, {
				id: (i: number) => i + 2,
				project_view_id: kanbanView2.id,
			}, false)
			const tasks = await TaskFactory.create(1, {
				project_id: projects[0].id,
			})
			await TaskBucketFactory.create(1, {
				task_id: tasks[0].id,
				bucket_id: bucketsView1[0].id,
				project_view_id: kanbanView1.id,
			})
			await TaskBucketFactory.create(1, {
				task_id: tasks[0].id,
				bucket_id: bucketsView2[0].id,
				project_view_id: kanbanView2.id,
			}, false)
			return {
				project: projects[0],
				listView,
				kanbanView1,
				kanbanView2,
				bucketsView1,
				bucketsView2,
				task: tasks[0],
			}
		}

		test('Does not show the bucket selector when opening a task from the list view', async ({authenticatedPage: page}) => {
			const {project, listView, task} = await createTaskWithMultipleKanbanViews()

			await page.goto(`/projects/${project.id}/${listView.id}`)
			await page.locator('.tasks .task').filter({hasText: task.title}).click()
			await expect(page).toHaveURL(new RegExp(`/tasks/${task.id}`))

			await expect(page.locator('.task-view .subtitle .bucket-name')).not.toBeVisible()
		})

		test('Shows the correct buckets when opening a task from the first kanban view', async ({authenticatedPage: page}) => {
			const {project, kanbanView1, bucketsView1, task} = await createTaskWithMultipleKanbanViews()

			await page.goto(`/projects/${project.id}/${kanbanView1.id}`)
			await expect(page.locator('.kanban .bucket .tasks .task').filter({hasText: task.title})).toBeVisible()
			await page.locator('.kanban .bucket .tasks .task').filter({hasText: task.title}).click()
			await expect(page).toHaveURL(new RegExp(`/tasks/${task.id}`))

			await expect(page.locator('.task-view .subtitle')).toContainText(bucketsView1[0].title)
			await page.locator('.task-view .subtitle .bucket-name').click()
			await expect(page.locator('.task-view .subtitle .dropdown-item')).toHaveCount(bucketsView1.length)
			for (const bucket of bucketsView1) {
				await expect(page.locator('.task-view .subtitle .dropdown-item').filter({hasText: bucket.title})).toBeVisible()
			}
		})

		test('Shows the correct buckets when opening a task from the second kanban view', async ({authenticatedPage: page}) => {
			const {project, kanbanView2, bucketsView2, task} = await createTaskWithMultipleKanbanViews()

			await page.goto(`/projects/${project.id}/${kanbanView2.id}`)
			await expect(page.locator('.kanban .bucket .tasks .task').filter({hasText: task.title})).toBeVisible()
			await page.locator('.kanban .bucket .tasks .task').filter({hasText: task.title}).click()
			await expect(page).toHaveURL(new RegExp(`/tasks/${task.id}`))

			await expect(page.locator('.task-view .subtitle')).toContainText(bucketsView2[0].title)
			await page.locator('.task-view .subtitle .bucket-name').click()
			await expect(page.locator('.task-view .subtitle .dropdown-item')).toHaveCount(bucketsView2.length)
			for (const bucket of bucketsView2) {
				await expect(page.locator('.task-view .subtitle .dropdown-item').filter({hasText: bucket.title})).toBeVisible()
			}
		})
	})

	test('Closes the dropdown after changing the bucket', async ({authenticatedPage: page}) => {
		const {project, view, buckets, task} = await createKanbanTaskInBucket()

		await page.goto(`/projects/${project.id}/${view.id}`)
		await expect(page.locator('.kanban .bucket .tasks .task').filter({hasText: task.title})).toBeVisible()
		await page.locator('.kanban .bucket .tasks .task').filter({hasText: task.title}).click()
		await expect(page).toHaveURL(new RegExp(`/tasks/${task.id}`))

		await page.locator('.task-view .subtitle .bucket-name').click()
		const dropdownMenu = page.locator('.task-view .subtitle .dropdown-menu')
		await expect(dropdownMenu).toBeVisible()

		await page.locator('.task-view .subtitle .dropdown-item').filter({hasText: buckets[1].title}).click()

		await expect(dropdownMenu).toBeHidden()
	})

	test('Renders the bucket dropdown above the remove assignee buttons', async ({authenticatedPage: page}) => {
		// A short, fixed breadcrumb anchors the dropdown over the assignee row.
		const {project, view, task} = await createKanbanTaskInBucket(
			{title: 'Board'},
			{title: (i: number) => i === 1 ? 'Open' : 'Closed'},
		)
		// Start at 100 to keep the fixture's logged-in user (ID 1).
		const users = await UserFactory.create(12, {
			id: (i: number) => 100 + i,
		}, false)
		await TaskAssigneeFactory.create(users.length, {
			task_id: task.id,
			user_id: (i: number) => users[i - 1].id,
		})

		await page.goto(`/projects/${project.id}/${view.id}`)
		await expect(page.locator('.kanban .bucket .tasks .task').filter({hasText: task.title})).toBeVisible()
		await page.locator('.kanban .bucket .tasks .task').filter({hasText: task.title}).click()
		await expect(page).toHaveURL(new RegExp(`/tasks/${task.id}`))

		const removeButtons = page.locator('.task-view .column.assignees .remove-assignee')
		await expect(removeButtons).toHaveCount(users.length)

		await page.locator('.task-view .subtitle .bucket-name').click()
		const dropdownMenu = page.locator('.task-view .subtitle .dropdown-menu')
		await expect(dropdownMenu).toBeVisible()

		const menuBox = (await dropdownMenu.boundingBox())!
		const covered: {x: number, y: number}[] = []
		for (const button of await removeButtons.all()) {
			const box = (await button.boundingBox())!
			const x = box.x + box.width / 2
			const y = box.y + box.height / 2
			if (x > menuBox.x && x < menuBox.x + menuBox.width
				&& y > menuBox.y && y < menuBox.y + menuBox.height) {
				covered.push({x, y})
			}
		}

		// Guard the assumption above: without an overlap the stacking check below
		// would pass without testing anything.
		expect(covered.length).toBeGreaterThan(0)

		for (const point of covered) {
			const dropdownIsOnTop = await page.evaluate(
				({x, y}) => document.elementFromPoint(x, y)?.closest('.dropdown-menu') !== null,
				point,
			)
			expect(dropdownIsOnTop).toBe(true)
		}
	})

	test('Keeps action buttons visible after changing the bucket', async ({authenticatedPage: page}) => {
		const {project, view, buckets, task} = await createKanbanTaskInBucket()

		await page.goto(`/projects/${project.id}/${view.id}`)
		await expect(page.locator('.kanban .bucket .tasks .task').filter({hasText: task.title})).toBeVisible()
		await page.locator('.kanban .bucket .tasks .task').filter({hasText: task.title}).click()
		await expect(page).toHaveURL(new RegExp(`/tasks/${task.id}`))

		// Change the bucket
		await page.locator('.task-view .subtitle .bucket-name').click()
		await page.locator('.task-view .subtitle .dropdown-item').filter({hasText: buckets[1].title}).click()
		await expect(page.locator('.global-notification')).toContainText('Success')

		// Action buttons should still be visible
		await expect(page.locator('.task-view .action-buttons .button').filter({hasText: 'Done'})).toBeVisible()
	})
})
