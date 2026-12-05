import {test, expect} from '../../support/fixtures'
import {UserProjectFactory} from '../../factories/users_project'
import {TaskFactory} from '../../factories/task'
import {TaskRelationFactory} from '../../factories/task_relation'
import {UserFactory} from '../../factories/user'
import {ProjectFactory} from '../../factories/project'
import {ProjectViewFactory} from '../../factories/project_view'
import {createProjects} from './prepareProjects'
import {BucketFactory} from '../../factories/bucket'
import {createTasksWithPriorities, createTasksWithSearch} from '../../support/filterTestHelpers'

test.describe('Project View List', () => {
	test('Should be an empty project', async ({authenticatedPage: page}) => {
		await createProjects(1)
		await page.goto('/projects/1')
		await expect(page).toHaveURL(/\/projects\/1\/1/)
		await expect(page.locator('.project-title')).toContainText('First Project')
		await expect(page.locator('.project-title-dropdown')).toBeVisible()
		await expect(page.locator('.has-text-centered.has-text-grey.is-italic').filter({hasText: 'This project is currently empty.'})).toBeVisible()
	})

	test('Should create a task with the default priority and allow clearing it', async ({
		authenticatedPage: page,
		apiContext,
		userToken,
	}) => {
		await createProjects(1)
		await BucketFactory.create(2, {
			project_view_id: 4,
		})

		const newTaskTitle = 'New task'

		await page.goto('/projects/1/1')
		await page.locator('.task-add textarea').fill(newTaskTitle)
		await page.locator('.task-add textarea').press('Enter')

		// A single new task opens as a page, the way clicking it in the list does
		await expect(page).toHaveURL(/\/tasks\/\d+$/)
		await expect(page.locator('.task-view .heading')).toContainText(newTaskTitle)

		await page.reload()
		const priority = page.getByRole('button', {name: 'Priority: High', exact: true})
		await expect(priority).toBeVisible()
		await priority.click()
		const taskPath = new URL(page.url()).pathname.slice(1)
		const saved = page.waitForResponse(response =>
			new URL(response.url()).pathname.endsWith(`/${taskPath}`) && response.request().method() === 'PATCH',
		)
		await page.getByRole('button', {name: 'Unset', exact: true}).click()
		expect((await saved).ok()).toBe(true)
		const response = await apiContext.get(taskPath, {headers: {Authorization: `Bearer ${userToken}`}})
		expect(response.ok()).toBe(true)
		expect(await response.json()).toMatchObject({priority: 0})

		await page.goBack()
		await expect(page.locator('.tasks')).toContainText(newTaskTitle)
	})

	test('Should create multiple tasks from multiline input and keep their order', async ({authenticatedPage: page}) => {
		await createProjects(1)
		await BucketFactory.create(2, {
			project_view_id: 4,
		})

		const titles = ['first multi task', 'second multi task', 'third multi task', 'fourth multi task']

		await page.goto('/projects/1/1')
		const input = [titles[0], `${titles[1]} !0`, `${titles[2]} !5`, titles[3]]
		await page.locator('.task-add textarea').fill(input.join('\n'))
		await page.locator('.task-add textarea').press('Enter')

		await expect(page.locator('.tasks')).toContainText(titles[3])
		await expect(page.locator('.tasks .task .tasktext')).toContainText(titles)
		// Several new tasks stay in the list instead of opening one of them
		await expect(page).toHaveURL(/\/projects\/1\/1$/)

		// The order must survive a reload, not only hold in memory
		await page.reload()
		await expect(page.locator('.tasks .task .tasktext')).toContainText(titles)
		const tasks = page.locator('.tasks .task')
		await expect(tasks.nth(0).locator('.priority-label')).toHaveText('High')
		await expect(tasks.nth(1).locator('.priority-label')).toHaveCount(0)
		await expect(tasks.nth(2).locator('.priority-label')).toHaveText('DO NOW')
		await expect(tasks.nth(3).locator('.priority-label')).toHaveText('High')
	})

	test('Should create subtasks from indented multiline input', async ({authenticatedPage: page}) => {
		await createProjects(1)
		await BucketFactory.create(2, {
			project_view_id: 4,
		})

		await page.goto('/projects/1/1')
		await page.locator('.task-add textarea').fill('Parent multi task\n  Sub multi task')
		await page.locator('.task-add textarea').press('Enter')

		await expect(page.locator('.tasks')).toContainText('Sub multi task')

		await page.reload()
		await expect(page.locator('ul.tasks > div > .single-task')).toBeVisible()
		await expect(page.locator('ul.tasks > div > .single-task').first()).toContainText('Parent multi task')
		await expect(page.locator('ul.tasks > div > .subtask-nested')).toBeVisible()
		await expect(page.locator('.subtask-nested')).toContainText('Sub multi task')
	})

	test('Should navigate to the task when the title is clicked', async ({authenticatedPage: page}) => {
		await createProjects(1)
		const tasks = await TaskFactory.create(5, {
			id: '{increment}',
			project_id: 1,
		})
		await page.goto('/projects/1/1')

		await page.locator('.tasks .task .tasktext').filter({hasText: tasks[0].title}).first().click()

		await expect(page).toHaveURL(new RegExp(`/tasks/${tasks[0].id}`))
	})

	test('Should mark overdue tasks with an icon, not only by color', async ({authenticatedPage: page}) => {
		await createProjects(1)
		const [overdue] = await TaskFactory.create(1, {
			id: 1,
			project_id: 1,
			due_date: new Date(Date.now() - 3 * 86_400_000).toISOString(),
		})
		const [future] = await TaskFactory.create(1, {
			id: 2,
			project_id: 1,
			due_date: new Date(Date.now() + 3 * 86_400_000).toISOString(),
		}, false)
		await page.goto('/projects/1/1')

		const overdueRow = page.locator('.tasks .task').filter({hasText: overdue.title})
		await expect(overdueRow.locator('.overdue-indicator svg')).toBeVisible()
		await expect(overdueRow.locator('.overdue-indicator')).toContainText('Overdue')
		await expect(page.locator('.tasks .task').filter({hasText: future.title}).locator('.overdue-indicator')).toHaveCount(0)
	})

	test('Should not see any elements for a project which is shared read only', async ({authenticatedPage: page}) => {
		await UserFactory.create(2)
		await UserProjectFactory.create(1, {
			project_id: 2,
			user_id: 1,
			permission: 0,
		})
		const projects = await ProjectFactory.create(2, {
			owner_id: '{increment}',
		})
		await page.goto(`/projects/${projects[1].id}/`)

		await expect(page.locator('.project-title-wrapper .icon')).not.toBeVisible()
		await expect(page.locator('input.input[placeholder="Add a task…"]')).not.toBeVisible()
	})

	test('Should only show the color of a project in the navigation and not in the list view', async ({authenticatedPage: page}) => {
		const projects = await ProjectFactory.create(1, {
			id: 1,
			hex_color: '00db60',
		})
		await TaskFactory.create(10, {
			project_id: projects[0].id,
		})
		await page.goto(`/projects/${projects[0].id}/1`)

		await expect(page.locator('.menu-list li .list-menu-link .color-bubble')).toHaveCSS('background-color', 'rgb(0, 219, 96)')
		await expect(page.locator('.tasks .color-bubble')).not.toBeVisible()
	})

	test('Should paginate for > 50 tasks', async ({authenticatedPage: page}) => {
		await createProjects(1)
		const tasks = await TaskFactory.create(100, {
			id: '{increment}',
			title: i => `task${i}`,
			project_id: 1,
		})
		await page.goto('/projects/1/1')

		await expect(page.locator('.tasks')).toContainText(tasks[20].title)
		await expect(page.locator('.tasks')).not.toContainText(tasks[99].title)

		await page.locator('.card-content .pagination .pagination-link').filter({hasText: '2'}).click()

		await expect(page).toHaveURL(/\?page=2/)
		await expect(page.locator('.tasks')).toContainText(tasks[99].title)
		await expect(page.locator('.tasks')).not.toContainText(tasks[20].title)
	})

	test('Should not navigate to a negative page when clicking previous on the first page', async ({authenticatedPage: page}) => {
		await createProjects(1)
		const tasks = await TaskFactory.create(100, {
			id: '{increment}',
			title: i => `task${i}`,
			project_id: 1,
		})
		await page.goto('/projects/1/1?page=1')

		await expect(page.locator('.tasks')).toContainText(tasks[20].title)

		const previous = page.locator('.card-content .pagination .pagination-previous')
		await expect(previous).toHaveAttribute('aria-disabled', 'true')
		await previous.click({force: true})

		await expect(page).not.toHaveURL(/\?page=0/)
		await expect(page.locator('.tasks')).toContainText(tasks[20].title)
		await expect(page.locator('.global-notification.is-danger, .global-notification.error')).not.toBeVisible()
	})

	test('Should show cross-project subtasks in their own project List view', async ({authenticatedPage: page}) => {
		const projects = await createProjects(2)

		await TaskFactory.create(1, {
			id: 1,
			title: 'Parent Task in Project A',
			project_id: projects[0].id,
		}, false)
		await TaskFactory.create(1, {
			id: 2,
			title: 'Subtask in Project B',
			project_id: projects[1].id,
		}, false)

		// Make task 2 a subtask of task 1
		await TaskRelationFactory.create(1, {
			id: 1,
			task_id: 2,
			other_task_id: 1,
			relation_kind: 'subtask',
		}, false)
		await TaskRelationFactory.create(1, {
			id: 2,
			task_id: 1,
			other_task_id: 2,
			relation_kind: 'parenttask',
		}, false)

		await page.goto(`/projects/${projects[1].id}/${projects[1].views[0].id}`)

		await expect(page.locator('.tasks')).toContainText('Subtask in Project B')
	})

	test('Should show same-project subtasks under their parent', async ({authenticatedPage: page}) => {
		const projects = await createProjects(1)

		await TaskFactory.create(1, {
			id: 1,
			title: 'Parent Task',
			project_id: projects[0].id,
		}, false)
		await TaskFactory.create(1, {
			id: 2,
			title: 'Subtask Same Project',
			project_id: projects[0].id,
		}, false)

		// Make task 2 a subtask of task 1
		await TaskRelationFactory.create(1, {
			id: 1,
			task_id: 2,
			other_task_id: 1,
			relation_kind: 'subtask',
		}, false)
		await TaskRelationFactory.create(1, {
			id: 2,
			task_id: 1,
			other_task_id: 2,
			relation_kind: 'parenttask',
		}, false)

		await page.goto(`/projects/${projects[0].id}/${projects[0].views[0].id}`)

		await expect(page.locator('.tasks')).toContainText('Parent Task')
		await expect(page.locator('.tasks')).toContainText('Subtask Same Project')

		await expect(page.locator('ul.tasks > div > .single-task')).toBeVisible()
		await expect(page.locator('ul.tasks > div > .subtask-nested')).toBeVisible()
	})

	test('Should respect filter query parameter from URL', async ({authenticatedPage: page}) => {
		await createProjects(1)
		const {highPriorityTasks, lowPriorityTasks} = await createTasksWithPriorities()

		await page.goto('/projects/1/1?filter=priority%20>=%204')

		await expect(page).toHaveURL(/filter=priority/)

		// Wait for tasks to load and verify high priority tasks are visible
		await expect(page.locator('.tasks')).toContainText(highPriorityTasks[0].title, {timeout: 10000})
		await expect(page.locator('.tasks')).toContainText(highPriorityTasks[1].title)

		// Verify low priority tasks are NOT visible
		await expect(page.locator('.tasks')).not.toContainText(lowPriorityTasks[0].title)
		await expect(page.locator('.tasks')).not.toContainText(lowPriorityTasks[1].title)
	})

	test('Should respect search query parameter from URL', async ({authenticatedPage: page}) => {
		await createProjects(1)
		const {searchableTask} = await createTasksWithSearch()

		await page.goto('/projects/1/1?s=meeting')

		await expect(page).toHaveURL(/s=meeting/)

		// Wait for tasks to load and verify searchable task is visible
		await expect(page.locator('.tasks')).toContainText(searchableTask.title, {timeout: 10000})

		// Only one task should be visible (the searchable one)
		await expect(page.locator('.tasks .task')).toHaveCount(1)
	})

	test('Should search in a view with a filter when the term contains a filter operator', async ({authenticatedPage: page}) => {
		await ProjectFactory.create(1, {title: 'First Project'})
		await ProjectViewFactory.create(1, {
			id: 1,
			project_id: 1,
			view_kind: 0,
			filter: JSON.stringify({filter: 'done = false'}),
		})
		// "meeting" contains the "in" operator
		const {searchableTask} = await createTasksWithSearch()

		await page.goto('/projects/1/1')
		await expect(page.locator('.tasks')).toContainText('Regular task 1')

		await page.locator('.filter-container button').filter({hasText: 'Filters'}).click()
		await page.locator('.filter-popup .filter-input .ProseMirror').fill('meeting')
		await page.locator('.filter-popup button').filter({hasText: 'Show results'}).click()

		await expect(page).toHaveURL(/s=meeting/)
		await expect(page.locator('.tasks .task')).toHaveCount(1)
		await expect(page.locator('.tasks')).toContainText(searchableTask.title)
	})
})
