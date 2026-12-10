import type {APIRequestContext, Locator} from '@playwright/test'
import {test, expect} from '../../support/fixtures'
import {setupApiUrl} from '../../support/authenticateUser'
import {TEST_PASSWORD} from '../../support/constants'
import {updateUserSettings} from '../../support/updateUserSettings'
import {BucketFactory} from '../../factories/bucket'
import {ProjectFactory} from '../../factories/project'
import {TaskFactory} from '../../factories/task'
import {TaskBucketFactory} from '../../factories/task_buckets'
import {TaskCommentFactory} from '../../factories/task_comment'
import {createDefaultViews} from '../project/prepareProjects'

async function copyCommentLink(comment: Locator, apiContext: APIRequestContext) {
	const response = await apiContext.get('info')
	expect(response.ok()).toBeTruthy()
	const {frontend_url: frontendUrl} = await response.json()
	await comment.getByRole('link', {name: 'Copy permalink to this comment'}).click()
	const url = new URL(await comment.page().evaluate(() => navigator.clipboard.readText()))
	expect(url.origin).toBe(new URL(frontendUrl).origin)
	expect(url.pathname + url.hash).toBe('/tasks/1#comment-15')
	return url
}

async function pasteAndSaveDescription(card: Locator) {
	const description = card.locator('.tiptap__task-description')
	await description.getByRole('button', {name: 'Edit', exact: true}).click()
	const editor = description.locator('.tiptap[contenteditable="true"]')
	await editor.press('End')
	await editor.press('Enter')
	await editor.press('ControlOrMeta+V')
	await description.getByRole('button', {name: 'Save', exact: true}).click()
	await expect(card.locator('.details.description [role="status"]')).toHaveText('Saved!')
}

function destinationPill(card: Locator) {
	return card.locator('.tiptap__task-description').getByRole('link', {name: /Destination task/})
}

test.describe('Task comment permalinks', () => {
	test.beforeEach(async ({page, currentUser}) => {
		await ProjectFactory.create(1, {owner_id: currentUser.id})
		await createDefaultViews(1)
		await TaskFactory.create(2, {
			project_id: 1,
			created_by_id: currentUser.id,
			title: (index: number) => index === 1 ? 'Destination task' : 'Source task',
			description: '<p>Existing description</p>',
		})
		await page.setViewportSize({width: 1280, height: 650})
	})

	test.describe('Clicking a saved link', () => {
		test.beforeEach(async () => {
			await TaskCommentFactory.create(15, {
				task_id: 1,
				comment: (index: number) => `<p>Comment number ${index}</p>`,
				created: (index: number) => new Date(Date.UTC(2026, 0, index)).toISOString(),
			})
		})

		test('jumps to the comment again on every click in the same task', async ({authenticatedPage: page, apiContext, userToken}) => {
			await page.goto('/tasks/1')
			const card = page.locator('.task-view')
			const target = card.locator('#comment-15')
			const copied = await copyCommentLink(target, apiContext)
			await pasteAndSaveDescription(card)
			await page.reload()

			const pill = destinationPill(card)
			await expect(pill).toHaveAttribute('href', copied.href)
			await expect(pill).toHaveAccessibleName(/Destination task Comment #15$/)
			await expect(pill.getByText('Comment #15', {exact: true})).toBeVisible()
			await expect(target).toBeVisible()
			await expect(target).not.toBeInViewport()
			await pill.click()
			await expect(page).toHaveURL(/\/tasks\/1#comment-15$/)
			await expect(target).toBeInViewport({ratio: 0.8})

			await pill.scrollIntoViewIfNeeded()
			await expect(target).not.toBeInViewport()
			await pill.click()
			await expect(target).toBeInViewport({ratio: 0.8})

			await updateUserSettings(apiContext, userToken, {language: 'ru-RU'})
			await page.reload()
			await expect(pill).toHaveAccessibleName(/Destination task Комментарий №15$/)
			await expect(pill.getByText('Комментарий №15', {exact: true})).toBeVisible()
		})

		test('opens another task at the comment inside the active Kanban dialog', async ({authenticatedPage: page, apiContext}) => {
			const [bucket] = await BucketFactory.create(1, {project_view_id: 4})
			await TaskBucketFactory.create(2, {
				task_id: '{increment}',
				bucket_id: bucket.id,
				project_view_id: 4,
			})
			await page.goto('/projects/1/4')
			const board = page.locator('.kanban')
			const dialog = page.locator('dialog[open].task-detail-view-modal')
			const target = dialog.locator('#comment-15')
			const source = board.locator('.bucket .tasks .task').filter({hasText: 'Source task'})
			await board.locator('.bucket .tasks .task').filter({hasText: 'Destination task'}).click()
			await expect(target).toBeVisible()
			await expect(target).not.toBeInViewport()
			const copied = await copyCommentLink(target, apiContext)
			await page.keyboard.press('Escape')
			await expect(dialog).toBeHidden()

			await source.click()
			await pasteAndSaveDescription(dialog)
			await page.keyboard.press('Escape')
			await expect(dialog).toBeHidden()
			await source.click()
			const pill = destinationPill(dialog)
			await expect(pill).toHaveAttribute('href', copied.href)
			await expect(target).toHaveCount(0)
			await pill.click()

			await expect(page).toHaveURL(/\/tasks\/1#comment-15$/)
			await expect(dialog.getByRole('heading', {name: 'Title'})).toHaveText('Destination task')
			await expect(board).toBeVisible()
			await expect(target).toBeInViewport({ratio: 0.8})
			expect(await dialog.locator('.modal-container').evaluate(element => element.scrollTop)).toBeGreaterThan(0)

			await page.reload()
			await expect(dialog.getByRole('heading', {name: 'Title'})).toHaveText('Destination task')
			await expect(target).toBeInViewport({ratio: 0.8})
		})

		test('opens an ordinary task link without a comment label or comment scroll', async ({authenticatedPage: page}) => {
			await page.goto('/tasks/2')
			const url = new URL('/tasks/1', page.url()).href
			await page.evaluate(value => navigator.clipboard.writeText(value), url)
			const source = page.locator('.task-view')
			await pasteAndSaveDescription(source)
			await page.reload()

			const pill = destinationPill(source)
			await expect(pill).toHaveAttribute('href', url)
			await expect(pill).not.toHaveAccessibleName(/Comment/)
			await pill.click()

			await expect(page).toHaveURL(/\/tasks\/1$/)
			const dialog = page.locator('dialog[open].task-detail-view-modal')
			await expect(dialog.getByRole('heading', {name: 'Title'})).toHaveText('Destination task')
			await expect(dialog.locator('#comment-15')).toBeVisible()
			await expect(dialog.locator('#comment-15')).not.toBeInViewport()
		})
	})

	test('waits for the later comment page on direct entry before scrolling', async ({authenticatedPage: page, apiContext}) => {
		const response = await apiContext.get('info')
		expect(response.ok()).toBeTruthy()
		const {max_items_per_page: pageSize} = await response.json()
		const targetId = pageSize + 10
		await TaskCommentFactory.create(targetId, {
			task_id: 1,
			comment: (index: number) => `<p>Comment number ${index}</p>`,
			created: (index: number) => new Date(Date.UTC(2026, 0, index)).toISOString(),
		})
		const laterPage = (url: URL) => url.pathname === '/api/v2/tasks/1/comments' && url.searchParams.get('page') === '2'
		let release = () => {}
		const gate = new Promise<void>(resolve => { release = resolve })
		await page.route(laterPage, async route => {
			await gate
			await route.continue()
		})
		const target = page.locator(`#comment-${targetId}`)

		try {
			await page.goto(`/tasks/1#comment-${targetId}`)
			await expect(page.locator('#comment-1')).toBeVisible()
			await expect(target).toHaveCount(0)
		} finally {
			release()
		}

		await expect(target).toContainText(`Comment number ${targetId}`)
		await expect(target).toBeInViewport({ratio: 0.8})
	})

	test('returns to the exact comment after signing in from a direct link', async ({page, currentUser}) => {
		await setupApiUrl(page)
		await TaskCommentFactory.create(15, {
			task_id: 1,
			comment: (index: number) => `<p>Comment number ${index}</p>`,
			created: (index: number) => new Date(Date.UTC(2026, 0, index)).toISOString(),
		})
		await page.goto('/tasks/1#comment-15')
		await expect(page).toHaveURL(/\/login$/)

		await page.locator('#username').fill(currentUser.username)
		await page.locator('#password').fill(TEST_PASSWORD)
		await page.getByRole('button', {name: 'Login', exact: true}).click()

		await expect(page).toHaveURL(/\/tasks\/1#comment-15$/)
		await expect(page.locator('#comment-15')).toBeInViewport({ratio: 0.8})
	})
})
