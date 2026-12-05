import type {APIRequestContext, Locator, Page} from '@playwright/test'
import {test, expect} from '../../support/fixtures'
import {pasteHtmlFromClipboard} from '../../support/commands'
import {login} from '../../support/authenticateUser'
import {ProjectFactory} from '../../factories/project'
import {TaskFactory} from '../../factories/task'
import {UserFactory} from '../../factories/user'
import {UserProjectFactory} from '../../factories/users_project'
import {createDefaultViews} from '../project/prepareProjects'

async function readRelations(api: APIRequestContext, headers: Record<string, string>, id: number) {
	const response = await api.get(`/api/v2/tasks/${id}`, {headers})
	expect(response.ok()).toBeTruthy()
	const task: {related_tasks?: Record<string, {id: number}[]>} = await response.json()
	return Object.fromEntries(Object.entries(task.related_tasks ?? {}).map(([kind, tasks]) => [
		kind,
		tasks.map(task => task.id).sort((a, b) => a - b),
	]))
}

async function pasteTaskLinks(page: Page, editor: Locator, ...urls: string[]) {
	await pasteHtmlFromClipboard(page, editor, urls.map(url => `<p><a href="${url}">${url}</a></p>`).join(''), urls.join('\n'))
}

test('adds one reciprocal relation for new links saved in the description', async ({
	authenticatedPage: page, apiContext, userToken, currentUser,
}) => {
	const [project] = await ProjectFactory.create(1)
	const [otherOwner] = await UserFactory.create(1, {id: 2}, false)
	const [readableProject] = await ProjectFactory.create(1, {id: 2, owner_id: otherOwner.id}, false)
	const [privateProject] = await ProjectFactory.create(1, {id: 3, owner_id: otherOwner.id}, false)
	await UserProjectFactory.create(1, {project_id: readableProject.id, user_id: currentUser.id, permission: 0})
	await UserProjectFactory.create(1, {id: 2, project_id: project.id, user_id: otherOwner.id, permission: 0}, false)
	await createDefaultViews(project.id)
	const [source] = await TaskFactory.create(1, {project_id: project.id, description: '<p>Original description</p>'})
	const [target] = await TaskFactory.create(1, {id: 2, project_id: readableProject.id}, false)
	const [privateTask] = await TaskFactory.create(1, {id: 3, project_id: privateProject.id}, false)
	const [external] = await TaskFactory.create(1, {id: 4, project_id: project.id}, false)
	const headers = {Authorization: `Bearer ${userToken}`}
	const {token: otherOwnerToken} = await login(null, apiContext, otherOwner)
	const otherOwnerHeaders = {Authorization: `Bearer ${otherOwnerToken}`}
	expect((await apiContext.get(`/api/v2/tasks/${privateTask.id}`, {headers})).status()).toBe(403)
	await page.goto(`/tasks/${source.id}`)
	const description = page.locator('.tiptap__task-description')
	await description.getByRole('button', {name: 'Edit', exact: true}).click()
	const editor = description.locator('.tiptap[contenteditable="true"]')
	const privateUrl = new URL(`/tasks/${privateTask.id}`, page.url()).href
	const targetUrl = new URL(`/tasks/${target.id}`, page.url()).href
	const missingUrl = new URL('/tasks/99999', page.url()).href
	await pasteTaskLinks(page, editor, privateUrl, missingUrl, targetUrl,
		`${targetUrl}#comment-1`, page.url(), `https://example.invalid/tasks/${external.id}`)
	await description.getByRole('button', {name: 'Save', exact: true}).click()
	const relation = page.locator('.task-relations .related-tasks').getByRole('link', {name: target.title})
	await expect.poll(() => readRelations(apiContext, headers, source.id)).toEqual({related: [target.id]})
	await expect(relation).toBeVisible()
	await expect(description.locator(`a[href="${privateUrl}"]`)).toBeVisible()
	await expect(description.locator(`a[href="${missingUrl}"]`)).toBeVisible()
	expect(await readRelations(apiContext, otherOwnerHeaders, source.id)).toEqual({related: [target.id]})
	expect(await readRelations(apiContext, otherOwnerHeaders, privateTask.id)).toEqual({})
	expect(await readRelations(apiContext, headers, target.id)).toEqual({related: [source.id]})

	await description.getByRole('button', {name: 'Edit', exact: true}).click()
	await editor.fill('Description without a link')
	await description.getByRole('button', {name: 'Save', exact: true}).click()
	await expect(page.locator('.details.description [role="status"]')).toHaveText('Saved!')
	await page.reload()
	await expect(description).toContainText('Description without a link')
	await expect(relation).toHaveCount(1)
	expect(await readRelations(apiContext, headers, source.id)).toEqual({related: [target.id]})
})

test('links tasks on comment creation and editing while keeping existing relation kinds', async ({
	authenticatedPage: page, apiContext, userToken,
}) => {
	const [project] = await ProjectFactory.create(1)
	await createDefaultViews(project.id)
	const [source, existing, first, second] = await TaskFactory.create(4, {project_id: project.id})
	const headers = {Authorization: `Bearer ${userToken}`}
	const response = await apiContext.post(`/api/v2/tasks/${source.id}/relations`, {
		headers,
		data: {
			other_task_id: existing.id,
			relation_kind: 'blocking',
		},
	})
	expect(response.ok()).toBeTruthy()
	await page.goto(`/tasks/${source.id}`)
	const firstUrl = new URL(`/tasks/${first.id}`, page.url()).href
	const secondUrl = new URL(`/tasks/${second.id}`, page.url()).href
	const existingUrl = new URL(`/tasks/${existing.id}`, page.url()).href
	const comments = page.locator('.comments')
	await pasteTaskLinks(page, comments.locator('.tiptap[contenteditable="true"]'), firstUrl, existingUrl)
	await comments.getByRole('button', {name: 'Comment', exact: true}).click()
	const comment = comments.locator('.comment[id^="comment-"]')
	await expect(comment).toBeVisible()
	await expect.poll(() => readRelations(apiContext, headers, source.id)).toEqual({
		blocking: [existing.id],
		related: [first.id],
	})

	await comment.getByRole('button', {name: 'Edit', exact: true}).click()
	const editor = comment.locator('.tiptap[contenteditable="true"]')
	await editor.press('ControlOrMeta+A')
	await pasteTaskLinks(page, editor, firstUrl, secondUrl, existingUrl)
	await comment.getByRole('button', {name: 'Save', exact: true}).click()
	await expect(page.locator('.task-relations .related-tasks').getByRole('link', {name: second.title})).toBeVisible()
	expect(await readRelations(apiContext, headers, source.id)).toEqual({
		blocking: [existing.id],
		related: [first.id, second.id],
	})
	expect(await readRelations(apiContext, headers, second.id)).toEqual({related: [source.id]})
})
