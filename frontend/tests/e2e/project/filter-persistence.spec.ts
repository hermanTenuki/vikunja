import {test, expect} from '../../support/fixtures'
import {BucketFactory} from '../../factories/bucket'
import {TaskFactory} from '../../factories/task'
import {TaskBucketFactory} from '../../factories/task_buckets'
import {createProjects} from './prepareProjects'

async function openFilterPopup(page) {
	await page.locator('.filter-container button').filter({hasText: 'Filters'}).click()
	await expect(page.locator('.filter-popup')).toBeVisible()
}

async function openAndSetFilters(page, filter = 'done = true') {
	await openFilterPopup(page)
	await page.locator('.filter-popup .filter-input .ProseMirror').fill(filter)
	await page.locator('.filter-popup button').filter({hasText: 'Show results'}).click()
}

test.describe('Filter Persistence Across Views', () => {
	test.beforeEach(async ({authenticatedPage: page}) => {
		await createProjects()
		await TaskFactory.create(5, {
			id: '{increment}',
			project_id: 1,
			title: 'Test Task {increment}',
		})
		await page.goto('/projects/1/1')
	})

	test('should persist filters in List view after page refresh', async ({authenticatedPage: page}) => {
		await openAndSetFilters(page)

		await expect(page).toHaveURL(/filter=/)

		await page.reload()

		await expect(page).toHaveURL(/filter=/)
	})

	test('should persist filters in Table view after page refresh', async ({authenticatedPage: page}) => {
		await page.goto('/projects/1/3')

		await openAndSetFilters(page)

		await expect(page).toHaveURL(/filter=/)

		await page.reload()

		await expect(page).toHaveURL(/filter=/)
	})

	test('should persist filters in Kanban view after page refresh', async ({authenticatedPage: page}) => {
		await page.goto('/projects/1/4')
		await expect(page.getByRole('button', {name: 'View actions'})).toHaveCount(0)
		await expect(page.locator('.switch-view-container a[href="/projects/1/4"]')).toBeVisible()

		await openAndSetFilters(page)

		await expect(page).toHaveURL(/filter=/)

		await page.reload()

		await expect(page).toHaveURL(/filter=/)
	})

	test('should only show a task without a due date when include nulls is ticked', async ({authenticatedPage: page}) => {
		await TaskFactory.create(1, {
			id: 1,
			project_id: 1,
			title: 'Overdue Task',
			due_date: new Date(Date.now() - 86_400_000).toISOString(),
		})
		await TaskFactory.create(1, {
			id: 2,
			project_id: 1,
			title: 'No Due Date Task',
		}, false)

		await page.goto('/projects/1/1')
		await expect(page.locator('.tasks')).toContainText('No Due Date Task')

		await openAndSetFilters(page, 'due_date < now')

		await expect(page.locator('.tasks')).toContainText('Overdue Task')
		await expect(page.locator('.tasks')).not.toContainText('No Due Date Task')

		const requestWithNulls = page.waitForRequest(request => {
			const url = new URL(request.url())
			return url.pathname.endsWith('/projects/1/views/1/tasks') &&
				url.searchParams.get('filter_include_nulls') === 'true'
		})

		await openFilterPopup(page)
		const includeNulls = page.locator('.filter-popup .fancy-checkbox').filter({hasText: 'Include Tasks which'})
		// The checkbox stretches across the flex column, so its centre misses the label.
		await includeNulls.locator('label').click()
		await expect(includeNulls.locator('input[type=checkbox]')).toBeChecked()
		await page.locator('.filter-popup button').filter({hasText: 'Show results'}).click()
		await requestWithNulls

		await expect(page.locator('.tasks')).toContainText('No Due Date Task')
		await expect(page.locator('.tasks')).toContainText('Overdue Task')
	})

	test('should handle URL sharing with filters', async ({authenticatedPage: page}) => {
		// Visit URL with pre-existing filter parameters
		await page.goto('/projects/1/4?filter=done%3Dtrue&s=Test')

		// Verify URL parameters are preserved
		await expect(page).toHaveURL(/filter=done%3Dtrue/)
		await expect(page).toHaveURL(/s=Test/)

		// Switch views and verify parameters persist
		await page.goto('/projects/1/3?filter=done%3Dtrue&s=Test')
		await expect(page).toHaveURL(/filter=done%3Dtrue/)
		await expect(page).toHaveURL(/s=Test/)
	})
})

test.describe('Compact Kanban controls', () => {
	test.use({hasTouch: true})

	for (const {name, width, height} of [
		{
			name: 'phone',
			width: 390,
			height: 844,
		},
		{
			name: 'landscape tablet',
			width: 1180,
			height: 820,
		},
	]) {
		test(`Can switch views and manage Kanban filters from the project title on a ${name}`, async ({authenticatedPage: page}) => {
			const [project] = await createProjects()
			const [list, , , kanban] = project.views
			await TaskFactory.create(2, {
				title: (index: number) => index === 1 ? 'Complete task' : 'Incomplete task',
				done: (index: number) => index === 1,
			})
			await BucketFactory.create(1, {project_view_id: 4})
			await TaskBucketFactory.create(2, {
				bucket_id: 1,
				project_view_id: 4,
			})
			await page.setViewportSize({width, height})
			await page.goto('/projects/1/4')

			const toolbar = page.locator('.switch-view-container')
			const projectTitle = page.locator('.project-title-wrapper').filter({hasText: 'First Project'})
			const actions = projectTitle.getByRole('button', {name: 'View actions'})
			const filterAction = projectTitle.getByRole('button', {name: 'Filters'})
			const filterDialog = page.getByRole('dialog', {name: 'Filters'})
			const incompleteTask = page.locator('.kanban').getByText('Incomplete task', {exact: true})
			await expect(incompleteTask).toBeVisible()
			await expect(toolbar).toBeHidden()
			await actions.focus()
			await page.keyboard.press('Enter')
			await expect(actions).toHaveAttribute('aria-expanded', 'true')
			await expect(projectTitle.getByRole('link', {name: kanban.title})).toHaveAttribute('aria-current', 'page')
			await page.keyboard.press('Tab')
			await expect(projectTitle.getByRole('link', {name: list.title})).toBeFocused()
			await page.keyboard.press('Escape')
			await expect(actions).toHaveAttribute('aria-expanded', 'false')
			await expect(actions).toBeFocused()

			await page.keyboard.press('Enter')
			await filterAction.press('Enter')
			await expect(filterDialog).toBeVisible()
			const filterInput = filterDialog.locator('.filter-input .ProseMirror')
			await expect(filterInput).toBeFocused()
			await filterInput.fill('done = true')
			await filterDialog.getByRole('button', {name: 'Show results'}).click()
			await expect(page).toHaveURL(/filter=/)
			await expect(incompleteTask).toHaveCount(0)
			await expect(page.locator('.kanban').getByText('Complete task', {exact: true})).toBeVisible()
			await expect(actions).toBeFocused()
			await expect(actions).toHaveAccessibleDescription('Filters applied')

			await actions.click()
			await filterAction.click()
			await filterDialog.getByRole('button', {name: 'Clear Filters'}).click()
			await expect(page).toHaveURL(/\/projects\/1\/4$/)
			await expect(incompleteTask).toBeVisible()
			await expect(actions).not.toHaveAccessibleDescription('Filters applied')

			await actions.click()
			await projectTitle.getByRole('link', {name: list.title}).click()
			await expect(page).toHaveURL(/\/projects\/1\/1$/)
			await expect(actions).toHaveCount(0)
			await page.goBack()
			await expect(page).toHaveURL(/\/projects\/1\/4$/)
			await expect(actions).toHaveAttribute('aria-expanded', 'false')
		})
	}
})
