import type {QueryClient} from '@tanstack/vue-query'
import {tasksRead, tasksRelationsCreate} from '@/client/generated'
import {ApiError} from '@/client/problem'
import {captureClientRequestContext, isClientRequestContextCurrent, isRequestContextAbort} from '@/client/requestContext'
import {parseTaskIdFromUrl} from '@/helpers/parseTaskIdFromUrl'
import {error} from '@/message'
import {invalidateTaskMembership} from './taskCache'
import {taskKeys} from './tasks'
import {isInTrashError} from './trashErrors'

const RELATION_ALREADY_EXISTS = 4008

function linkedTaskIds(html: string): Set<number> {
	const ids = new Set<number>()
	if (!html) return ids
	const template = document.createElement('template')
	template.innerHTML = html
	for (const anchor of template.content.querySelectorAll<HTMLAnchorElement>('a[href]')) {
		const href = anchor.getAttribute('href')?.trim() ?? ''
		if (!/^https?:\/\//i.test(href) || anchor.closest('blockquote[data-comment-id]')) continue
		const id = parseTaskIdFromUrl(href)
		if (id !== null && Number.isSafeInteger(id)) ids.add(id)
	}
	return ids
}

function isUnavailable(cause: unknown) {
	return (cause instanceof ApiError && (cause.status === 403 || cause.status === 404)) || isInTrashError(cause)
}

export async function relateNewTaskLinks(client: QueryClient, taskId: number, savedHtml: string, previousHtml = '') {
	if (!savedHtml || savedHtml === previousHtml) return
	const request = captureClientRequestContext()
	try {
		const previous = linkedTaskIds(previousHtml)
		const newTargets = [...linkedTaskIds(savedHtml)].filter(id => id !== taskId && !previous.has(id))
		if (newTargets.length === 0) return

		const {data: task} = await tasksRead({path: {task: taskId}})
		const existing = new Set(Object.values(task.related_tasks ?? {}).flatMap(tasks => (tasks ?? []).map(task => task.id)))
		const related: number[] = []
		let failure: unknown
		for (const id of newTargets) {
			if (!isClientRequestContextCurrent(request)) return
			if (existing.has(id)) continue
			try {
				await tasksRelationsCreate({
					path: {task: taskId},
					body: {
						other_task_id: id,
						relation_kind: 'related',
					},
				})
				related.push(id)
			} catch (cause) {
				if (isRequestContextAbort(cause)) return
				if (cause instanceof ApiError && cause.code === RELATION_ALREADY_EXISTS) related.push(id)
				else if (!isUnavailable(cause)) failure ??= cause
			}
		}
		if (!isClientRequestContextCurrent(request)) return
		if (failure) error(failure)
		if (related.length > 0) {
			await Promise.all([
				invalidateTaskMembership(client, taskId, 'active'),
				...related.map(id => client.invalidateQueries({queryKey: [...taskKeys.details, id]})),
			])
		}
	} catch (cause) {
		// The editor has already saved its text, so report relation failures separately.
		if (isClientRequestContextCurrent(request) && !isRequestContextAbort(cause) && !isUnavailable(cause)) error(cause)
	}
}
