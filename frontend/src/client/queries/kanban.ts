import {queryOptions, type QueryClient, type QueryKey} from '@tanstack/vue-query'
import {
	bucketsList,
	projectViewBucketsTasksList,
	projectViewTasksList,
	type Bucket,
	type Task,
	type TaskPosition,
} from '@/client/generated'
import {normalizeTask, type TaskFilterParams, type TaskResponse} from './tasks'

export const TASKS_PER_BUCKET = 25
export const BUCKET_TASK_PARAMS = {
	per_page: TASKS_PER_BUCKET,
	expand: ['comment_count', 'is_unread'],
} satisfies TaskFilterParams

export type BucketResponse = Omit<Bucket,
	'id' |
	'title' |
	'count' |
	'limit' |
	'position' |
	'tasks'
> & {
	id: number
	title: string
	count: number
	limit: number
	position: number
	tasks: TaskResponse[]
}

export type BoardData = {buckets: BucketResponse[], pages: Record<number, number>}

export function normalizeBucket(bucket: Bucket): BucketResponse {
	if (typeof bucket.id !== 'number') {
		throw new Error('Bucket response is missing an id')
	}

	return {
		...bucket,
		id: bucket.id,
		title: bucket.title ?? '',
		count: bucket.count ?? 0,
		limit: bucket.limit ?? 0,
		position: bucket.position ?? 0,
		tasks: (bucket.tasks ?? []).map(normalizeTask),
	}
}

export function bucketHasMore(bucket: BucketResponse): boolean {
	return bucket.tasks.length < bucket.count
}

export async function fetchBucketPage(
	path: {project: number, view: number},
	params: TaskFilterParams,
	bucket: number,
	page: number,
	signal?: AbortSignal,
): Promise<Task[]> {
	const {data} = await projectViewTasksList({
		path,
		query: {
			...params,
			...BUCKET_TASK_PARAMS,
			page,
			sort_by: ['position'],
			order_by: ['asc'],
			filter: `${params.filter ? `(${params.filter}) && ` : ''}bucket_id = ${bucket}`,
		},
		signal,
	})
	return data.items ?? []
}

export function appendBucketTasks(bucket: BucketResponse, tasks: Task[]): BucketResponse {
	const loaded = new Set(bucket.tasks.map(task => task.id))
	return {
		...bucket,
		tasks: [...bucket.tasks, ...tasks.map(normalizeTask).filter(task => !loaded.has(task.id))],
	}
}

export const kanbanKeys = {
	all: ['kanban'] as const,
	view: (project: number, view: number) => [...kanbanKeys.all, project, view] as const,
	board: (project: number, view: number, params: TaskFilterParams = {}) =>
		[...kanbanKeys.view(project, view), params] as const,
	projectOf: (key: QueryKey): number | undefined => key[1] as number | undefined,
	viewOf: (key: QueryKey): number | undefined => key[2] as number | undefined,
	paramsOf: (key: QueryKey): TaskFilterParams | undefined => key[3] as TaskFilterParams | undefined,
}

// Own key root: everything under kanbanKeys holds BoardData.
export const bucketKeys = {
	all: ['buckets'] as const,
	list: (project: number, view: number) => [...bucketKeys.all, project, view] as const,
}

export function bucketsQuery(project: number, view: number) {
	return queryOptions({
		queryKey: bucketKeys.list(project, view),
		queryFn: async ({signal}): Promise<Bucket[]> =>
			(await bucketsList({path: {project, view}, signal})).data.items ?? [],
		enabled: project !== 0 && view !== 0,
	})
}

export function kanbanQuery(project: number, view: number, params: TaskFilterParams = {}) {
	const queryKey = kanbanKeys.board(project, view, params)
	return queryOptions({
		queryKey,
		queryFn: async ({signal, client}): Promise<BoardData> => {
			const loadedPages = client.getQueryData<BoardData>(queryKey)?.pages
			const {data} = await projectViewBucketsTasksList({
				path: {project, view},
				query: {...params, ...BUCKET_TASK_PARAMS},
				signal,
			})
			const buckets = (data.items ?? []).map(normalizeBucket)
			const pages: BoardData['pages'] = {}
			const refreshed = await Promise.all(buckets.map(async bucket => {
				const depth = Math.min(loadedPages?.[bucket.id] ?? 1, Math.ceil(bucket.count / TASKS_PER_BUCKET))
				let current = bucket
				let page = 1
				while (page < depth && bucketHasMore(current)) {
					page++
					const tasks = await fetchBucketPage({project, view}, params, bucket.id, page, signal)
					current = appendBucketTasks(current, tasks)
				}
				pages[bucket.id] = page
				return current
			}))
			return {
				buckets: refreshed,
				pages,
			}
		},
		enabled: project !== 0 && view !== 0,
	})
}

export function refreshKanbanPositions(client: QueryClient, positions?: TaskPosition[] | null, movedView?: number) {
	const views = new Set(positions?.filter(item => item.rebalanced).map(item => item.project_view_id))
	if (movedView !== undefined) views.add(movedView)
	if (views.size === 0) return
	return client.refetchQueries({
		queryKey: kanbanKeys.all,
		predicate: query => query.state.data !== undefined && views.has(kanbanKeys.viewOf(query.queryKey)),
	})
}
