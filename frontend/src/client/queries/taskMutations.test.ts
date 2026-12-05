import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import {QueryClient, QueryObserver} from '@tanstack/vue-query'
import {taskKeys, tasksQuery} from './tasks'
import {
	bucketKeys,
	kanbanKeys,
	kanbanQuery,
	normalizeBucket,
	type BoardData,
} from './kanban'
import {
	addTaskAssigneeMutationOptions,
	bulkCreateTasksMutationOptions,
	createTaskMutationOptions,
	deleteTaskMutationOptions,
	duplicateTaskMutationOptions,
	moveTaskMutationOptions,
	taskWriteBody,
	updateTaskMutationOptions,
	updateTaskPositionMutationOptions,
} from './taskMutations'
import {trashKeys} from './trash'
import {timeEntryKeys} from './timeEntries'
import type {Task, PaginatedTask} from '@/client/generated'

const sdk = vi.hoisted(() => ({
	bucketsList: vi.fn(),
	patchTasksRead: vi.fn(),
	projectTasksList: vi.fn(),
	projectViewBucketsTasksList: vi.fn(),
	projectViewTasksList: vi.fn(),
	taskAssigneesCreate: vi.fn(),
	taskBucketUpdate: vi.fn(),
	tasksBulkCreate: vi.fn(),
	tasksCreate: vi.fn(),
	tasksDelete: vi.fn(),
	tasksDuplicate: vi.fn(),
	tasksPositionUpdate: vi.fn(),
}))
vi.mock('@/client/generated', () => sdk)
vi.mock('@/message', () => ({
	error: vi.fn(),
	success: vi.fn(),
	translatedError: (message: string) => new Error(message),
}))
vi.mock('@/client/requestContext', () => ({
	captureClientRequestContext: () => 1,
	assertClientRequestContext: vi.fn(),
	isClientRequestContextCurrent: vi.fn(() => true),
	isRequestContextAbort: () => false,
}))

async function seedScrolledBoard() {
	const {projectKeys} = await import('./projects')
	const client = new QueryClient()
	sdk.projectViewBucketsTasksList.mockResolvedValue({
		data: {
			items: [{
				id: 3,
				count: 30,
				tasks: Array.from({length: 30}, (_, index) => ({id: index + 1, project_id: 1})),
			}],
		},
	})
	sdk.projectTasksList.mockResolvedValue({data: {items: [], total: 0}})
	client.setQueryData(projectKeys.detail(1), {
		id: 1,
		views: [{id: 2, bucket_configuration_mode: 'manual', default_bucket_id: 3}],
	})
	const board = kanbanQuery(1, 2)
	const list = tasksQuery({project: 1})
	const observers = [
		new QueryObserver(client, {queryKey: board.queryKey, queryFn: board.queryFn}),
		new QueryObserver(client, {queryKey: list.queryKey, queryFn: list.queryFn}),
	].map(observer => observer.subscribe(() => {}))
	await vi.waitFor(() => {
		expect(client.getQueryData(board.queryKey)).toBeDefined()
		expect(client.getQueryData(list.queryKey)).toBeDefined()
	})
	client.setQueryData<BoardData>(board.queryKey, current => current && {...current, pages: {3: 2}})
	return {client, board, list, unsubscribe: () => observers.forEach(stop => stop())}
}

async function seedDefaultBucketBoards() {
	const {projectKeys} = await import('./projects')
	const client = new QueryClient()
	client.setQueryData(projectKeys.detail(1), {
		id: 1,
		views: [
			{id: 2, bucket_configuration_mode: 'manual', default_bucket_id: 4},
			{id: 5, bucket_configuration_mode: 'manual'},
		],
	})
	client.setQueryData(kanbanKeys.board(1, 2), {
		buckets: [
			normalizeBucket({id: 3, count: 0, tasks: []}),
			normalizeBucket({id: 4, count: 0, tasks: []}),
		],
		pages: {3: 1, 4: 1},
	})
	client.setQueryData(kanbanKeys.board(1, 5), {
		buckets: [normalizeBucket({id: 6, count: 0, tasks: []})],
		pages: {6: 1},
	})
	return client
}

describe('task mutations', () => {
	beforeEach(() => vi.resetAllMocks())
	afterEach(() => vi.useRealTimers())

	it('sends only writable fields and reconciles loaded detail', async () => {
		const client = new QueryClient()
		client.setQueryData(taskKeys.detail(1), {id: 1, title: 'old'})
		sdk.patchTasksRead.mockResolvedValue({data: {id: 1, title: 'new'}})
		await client.getMutationCache()
			.build(client, updateTaskMutationOptions())
			.execute({id: 1, title: 'new', labels: [{id: 2}], created: '2026-01-01'})
		expect(sdk.patchTasksRead).toHaveBeenCalledWith({
			path: {task: 1},
			body: [{op: 'add', path: '/title', value: 'new'}],
		})
		expect(client.getQueryData<Task>(taskKeys.detail(1))?.title).toBe('new')
	})

	it('addresses the delete endpoint by task id', async () => {
		const client = new QueryClient()
		sdk.tasksDelete.mockResolvedValue({})
		await client.getMutationCache()
			.build(client, deleteTaskMutationOptions())
			.execute(1)
		expect(sdk.tasksDelete).toHaveBeenCalledWith({path: {task: 1}})
	})

	it('patches embedded assignees without creating an assignee cache', async () => {
		const client = new QueryClient()
		client.setQueryData(taskKeys.detail(1), {id: 1, assignees: []})
		sdk.taskAssigneesCreate.mockResolvedValue({data: {user_id: 2}})
		await client.getMutationCache()
			.build(client, addTaskAssigneeMutationOptions())
			.execute({taskId: 1, user: {id: 2, username: 'alice'}})
		expect(client.getQueryData<Task>(taskKeys.detail(1))?.assignees).toEqual([{id: 2, username: 'alice'}])
		expect(client.getQueryCache().getAll()).toHaveLength(1)
	})

	it('rolls back an optimistic bucket move when the request fails', async () => {
		const client = new QueryClient()
		const key = kanbanKeys.board(1, 2)
		const original: BoardData = {
			buckets: [
				normalizeBucket({id: 3, count: 1, tasks: [{id: 1, bucket_id: 3}]}),
				normalizeBucket({id: 4, count: 0, tasks: []}),
			],
			pages: {3: 1, 4: 1},
		}
		client.setQueryData(key, original)
		sdk.taskBucketUpdate.mockImplementation(() => {
			expect(client.getQueryData<BoardData>(key)?.buckets[1].tasks).toMatchObject([{id: 1, bucket_id: 4}])
			throw new Error('denied')
		})
		await expect(client.getMutationCache()
			.build(client, moveTaskMutationOptions())
			.execute({project: 1, view: 2, bucket: 4, task: {id: 1}})).rejects.toThrow('denied')
		expect(client.getQueryData(key)).toEqual(original)
	})

	it('rolls back only the caches holding the task', async () => {
		const client = new QueryClient()
		const key = taskKeys.list({project: 1})
		const other = taskKeys.list({project: 2})
		client.setQueryData(key, {items: [{id: 1, title: 'old'}], total: 1})
		client.setQueryData(other, {items: [{id: 9, title: 'other'}], total: 1})
		sdk.patchTasksRead.mockImplementation(() => {
			client.setQueryData(other, {items: [{id: 9, title: 'meanwhile'}], total: 1})
			throw new Error('denied')
		})
		await expect(client.getMutationCache()
			.build(client, updateTaskMutationOptions(true))
			.execute({id: 1, title: 'new'})).rejects.toThrow('denied')
		expect(client.getQueryData<PaginatedTask>(other)?.items).toEqual([{id: 9, title: 'meanwhile'}])
		expect(client.getQueryData<PaginatedTask>(key)?.items).toEqual([{id: 1, title: 'old'}])
	})

	it('leaves fetches of caches without the task running', async () => {
		const client = new QueryClient()
		const other = taskKeys.list({project: 2})
		client.setQueryData(taskKeys.list({project: 1}), {items: [{id: 1, title: 'old'}], total: 1})
		let release: (page: PaginatedTask) => void = () => {}
		const pending = client.fetchQuery({
			queryKey: other,
			queryFn: () => new Promise<PaginatedTask>(resolve => { release = resolve }),
		})
		sdk.patchTasksRead.mockResolvedValue({data: {id: 1, title: 'new'}})
		await client.getMutationCache()
			.build(client, updateTaskMutationOptions(true))
			.execute({id: 1, title: 'new'})
		release({items: [{id: 9}], total: 1})
		await expect(pending).resolves.toMatchObject({items: [{id: 9}]})
		expect(client.getQueryData<PaginatedTask>(other)?.items).toEqual([{id: 9}])
	})

	it('retains successful bulk batches and input alignment after partial failure', async () => {
		const client = new QueryClient()
		sdk.tasksBulkCreate.mockImplementation(({body}) => {
			if (body.tasks[0].title === '100') throw new Error('failed batch')
			return {data: {tasks: body.tasks.map((task: Task) => ({...task, id: 7}))}}
		})
		const input = Array.from({length: 101}, (_, index) => ({title: String(index), project_id: 1}))
		const result = await client.getMutationCache()
			.build(client, bulkCreateTasksMutationOptions())
			.execute(input)
		expect(result.tasks[0]).toMatchObject({id: 7, title: '0'})
		expect(result.tasks[99]).toMatchObject({id: 7, title: '99'})
		expect(result.tasks[100]).toBeNull()
		expect(result.error).toBeInstanceOf(Error)
	})

	it('stops a bulk write before the next batch when the identity changes', async () => {
		const {assertClientRequestContext, isClientRequestContextCurrent} = await import('@/client/requestContext')
		const client = new QueryClient()
		sdk.tasksBulkCreate.mockImplementation(({body}) => {
			vi.mocked(isClientRequestContextCurrent).mockReturnValue(false)
			vi.mocked(assertClientRequestContext).mockImplementation(() => {
				throw new DOMException('Changed identity', 'AbortError')
			})
			return {data: {tasks: body.tasks.map((task: Task) => ({...task, id: 1}))}}
		})
		await expect(client.getMutationCache()
			.build(client, bulkCreateTasksMutationOptions())
			.execute(Array.from({length: 101}, (_, index) => ({title: String(index), project_id: 1}))))
			.rejects.toThrow('Changed identity')
		expect(sdk.tasksBulkCreate).toHaveBeenCalledTimes(1)
	})

	it('keeps the cached per-view position when the moved task comes back without one', async () => {
		const client = new QueryClient()
		const key = kanbanKeys.board(1, 2)
		client.setQueryData(key, {
			buckets: [
				{id: 3, count: 1, tasks: [{id: 1, position: 42, bucket_id: 3}]},
				{id: 4, count: 0, tasks: []},
			],
			pages: {3: 1, 4: 1},
		})
		sdk.taskBucketUpdate.mockResolvedValue({data: {bucket_id: 4, task: {id: 1, position: 0}}})
		await client.getMutationCache()
			.build(client, moveTaskMutationOptions())
			.execute({project: 1, view: 2, bucket: 4, task: {id: 1}})
		expect(client.getQueryData<BoardData>(key)?.buckets[1].tasks)
			.toMatchObject([{id: 1, position: 42, bucket_id: 4}])
	})

	it('refreshes positions on all loaded pages after a drag rebalances the view', async () => {
		const client = new QueryClient()
		const board = kanbanQuery(1, 2, {filter: 'done = false'})
		const oldTasks = Array.from({length: 27}, (_, i) => ({id: i + 1, position: 100 + i}))
		const bucket = {id: 4, count: oldTasks.length}
		sdk.projectViewBucketsTasksList.mockResolvedValueOnce({data: {items: [{...bucket, tasks: oldTasks.slice(0, 25)}]}})
		await client.fetchQuery(board)
		client.setQueryData<BoardData>(board.queryKey, {
			buckets: [normalizeBucket({...bucket, tasks: oldTasks})],
			pages: {4: 2},
		})

		const tasks = [oldTasks[2], ...oldTasks.slice(0, 2), ...oldTasks.slice(3)].map((task, i) => ({
			...task,
			position: (i + 1) * 100_000,
		}))
		sdk.tasksPositionUpdate.mockResolvedValue({data: {project_view_id: 2, position: tasks[0].position, rebalanced: true}})
		sdk.projectViewBucketsTasksList.mockResolvedValue({data: {items: [{...bucket, tasks: tasks.slice(0, 25)}]}})
		sdk.projectViewTasksList.mockResolvedValue({data: {items: tasks.slice(25)}})
		await client.getMutationCache().build(client, updateTaskPositionMutationOptions()).execute({
			taskId: 3,
			project_view_id: 2,
			position: 0.005,
		})

		expect(sdk.projectViewTasksList).toHaveBeenCalledWith(expect.objectContaining({
			path: {project: 1, view: 2},
			query: expect.objectContaining({filter: '(done = false) && bucket_id = 4', page: 2}),
		}))
		expect(client.getQueryData<BoardData>(board.queryKey)).toMatchObject({
			buckets: [{id: 4, tasks}],
			pages: {4: 2},
		})
	})

	it('renames the moved view bucket on the cached task and leaves other views alone', async () => {
		const client = new QueryClient()
		const detail = taskKeys.detail(1, ['buckets'])
		client.setQueryData(detail, {
			id: 1,
			buckets: [
				{id: 3, project_view_id: 2, title: 'To-Do'},
				{id: 8, project_view_id: 5, title: 'Backlog'},
			],
		})
		client.setQueryData(kanbanKeys.board(1, 2), {
			buckets: [
				{id: 3, project_view_id: 2, title: 'To-Do', count: 1, tasks: [{id: 1}]},
				{id: 4, project_view_id: 2, title: 'Done', count: 0, tasks: []},
			],
			pages: {3: 1, 4: 1},
		})
		sdk.taskBucketUpdate.mockResolvedValue({data: {bucket_id: 4, task: {id: 1}}})
		await client.getMutationCache()
			.build(client, moveTaskMutationOptions())
			.execute({project: 1, view: 2, bucket: 4, task: {id: 1}})
		expect(client.getQueryData<Task>(detail)?.buckets).toMatchObject([
			{id: 4, project_view_id: 2, title: 'Done'},
			{id: 8, project_view_id: 5, title: 'Backlog'},
		])
	})

	it('renames the moved view bucket from the cached bucket list when no board is cached', async () => {
		const client = new QueryClient()
		const detail = taskKeys.detail(1, ['buckets'])
		const queryFn = vi.fn(() => ({id: 1, buckets: [{id: 3, project_view_id: 2, title: 'To-Do'}]}))
		const unsubscribe = new QueryObserver(client, {queryKey: detail, queryFn}).subscribe(() => {})
		await vi.waitFor(() => expect(queryFn).toHaveBeenCalledTimes(1))
		client.setQueryData(bucketKeys.list(1, 2), [
			{id: 3, project_view_id: 2, title: 'To-Do'},
			{id: 4, project_view_id: 2, title: 'Done'},
		])
		sdk.taskBucketUpdate.mockResolvedValue({data: {bucket_id: 4, task: {id: 1}}})
		await client.getMutationCache()
			.build(client, moveTaskMutationOptions())
			.execute({project: 1, view: 2, bucket: 4, task: {id: 1}})
		expect(client.getQueryData<Task>(detail)?.buckets).toMatchObject([
			{id: 4, project_view_id: 2, title: 'Done'},
		])
		expect(queryFn).toHaveBeenCalledTimes(1)
		unsubscribe()
	})

	it('refetches the watched task detail when neither the board nor the bucket list is cached', async () => {
		const client = new QueryClient()
		const queryFn = vi.fn(() => ({id: 1, buckets: [{id: 3, project_view_id: 2, title: 'To-Do'}]}))
		const observer = new QueryObserver(client, {queryKey: taskKeys.detail(1, ['buckets']), queryFn})
		const unsubscribe = observer.subscribe(() => {})
		await vi.waitFor(() => expect(queryFn).toHaveBeenCalledTimes(1))
		sdk.taskBucketUpdate.mockResolvedValue({data: {bucket_id: 4, task: {id: 1}}})
		await client.getMutationCache()
			.build(client, moveTaskMutationOptions())
			.execute({project: 1, view: 2, bucket: 4, task: {id: 1}})
		await vi.waitFor(() => expect(queryFn).toHaveBeenCalledTimes(2))
		unsubscribe()
	})

	it('reorders only cached lists for the affected view', async () => {
		const client = new QueryClient()
		const key = taskKeys.list({project: 1, view: 2, params: {sort_by: ['position']}})
		const other = taskKeys.list({project: 1, view: 3, params: {sort_by: ['position']}})
		const data = {items: [{id: 1, position: 1}, {id: 2, position: 2}], total: 2}
		client.setQueryData(key, data)
		client.setQueryData(other, data)
		sdk.tasksPositionUpdate.mockResolvedValue({data: {position: 3}})
		await client.getMutationCache()
			.build(client, updateTaskPositionMutationOptions())
			.execute({taskId: 1, project_view_id: 2, position: 3})
		expect(client.getQueryData<PaginatedTask>(key)?.items?.map(task => task.id)).toEqual([2, 1])
		expect(client.getQueryData(other)).toEqual(data)
	})

	it('reorders descending lists in their own direction and leaves unsorted ones alone', async () => {
		const client = new QueryClient()
		const descending = taskKeys.list({
			project: 1,
			view: 2,
			params: {sort_by: ['position'], order_by: ['desc']},
		})
		const search = taskKeys.list({project: 1, view: 2, params: {q: 'term'}})
		const data = {items: [{id: 2, position: 2}, {id: 1, position: 1}], total: 2}
		client.setQueryData(descending, data)
		client.setQueryData(search, data)
		sdk.tasksPositionUpdate.mockResolvedValue({data: {position: 3}})
		await client.getMutationCache()
			.build(client, updateTaskPositionMutationOptions())
			.execute({taskId: 1, project_view_id: 2, position: 3})
		expect(client.getQueryData<PaginatedTask>(descending)?.items?.map(task => task.id)).toEqual([1, 2])
		expect(client.getQueryData<PaginatedTask>(search)?.items?.map(task => task.id)).toEqual([2, 1])
	})

	it('serializes clearing a date and relative reminders as valid API dates', () => {
		expect(taskWriteBody({
			due_date: '',
			reminders: [{relative_to: 'due_date', relative_period: -60, reminder: ''}],
		})).toEqual({
			due_date: '0001-01-01T00:00:00Z',
			reminders: [{
				relative_to: 'due_date',
				relative_period: -60,
				reminder: '0001-01-01T00:00:00Z',
			}],
		})
	})

	it('leaves boards without the completed task untouched and unfetched', async () => {
		const {projectKeys} = await import('./projects')
		const client = new QueryClient()
		const otherKey = kanbanKeys.board(1, 5)
		const otherBoard: BoardData = {
			buckets: [
				normalizeBucket({id: 6, count: 0, tasks: []}),
				normalizeBucket({id: 7, count: 0, tasks: []}),
			],
			pages: {6: 1, 7: 1},
		}
		client.setQueryData(projectKeys.detail(1), {
			id: 1,
			views: [{id: 2, done_bucket_id: 4}, {id: 5, done_bucket_id: 7}],
		})
		client.setQueryData(kanbanKeys.board(1, 2), {
			buckets: [
				{id: 3, count: 1, tasks: [{id: 1, done: false}]},
				{id: 4, count: 0, tasks: []},
			],
			pages: {3: 1, 4: 1},
		})
		client.setQueryData(otherKey, otherBoard)
		sdk.patchTasksRead.mockResolvedValue({data: {id: 1, project_id: 1, done: true}})
		await client.getMutationCache()
			.build(client, updateTaskMutationOptions())
			.execute({id: 1, done: true})
		// structural sharing hides no-op rewrites, so count writes instead: 1 = seed only
		expect(client.getQueryState(otherKey)?.dataUpdateCount).toBe(1)
		expect(sdk.projectViewBucketsTasksList).not.toHaveBeenCalled()
	})

	it('stamps the repeated card with now in every cached board and keeps the time on a plain edit', async () => {
		vi.useFakeTimers({toFake: ['Date']})
		vi.setSystemTime(new Date('2026-11-07T12:00:00Z'))
		const client = new QueryClient()
		const old = '2026-10-01T00:00:00Z'
		const card = {id: 1, done: false, bucket_entered_at: old}
		const sibling = {id: 2, done: false, bucket_entered_at: old}
		const boardKeys = [kanbanKeys.board(1, 2), kanbanKeys.board(1, 5)]
		const filterBoard = kanbanKeys.board(1, 7)
		client.setQueryData(filterBoard, {buckets: [{id: 9, count: 1, tasks: [{id: 1, done: false}]}], pages: {9: 1}})
		boardKeys.forEach((key, index) => client.setQueryData(key, {
			buckets: [{id: index + 3, count: 2, tasks: [card, sibling]}],
			pages: {[index + 3]: 1},
		}))
		const run = (input: Task & {id: number}) => client.getMutationCache()
			.build(client, updateTaskMutationOptions())
			.execute(input)
		const entered = (key: readonly unknown[]) => client.getQueryData<BoardData>(key)?.buckets[0].tasks
			.map(task => task.bucket_entered_at)

		sdk.patchTasksRead.mockResolvedValue({data: {id: 1, project_id: 1, done: false, title: 'renamed'}})
		await run({id: 1, title: 'renamed'})
		expect(boardKeys.map(entered)).toEqual([[old, old], [old, old]])

		sdk.patchTasksRead.mockResolvedValue({data: {id: 1, project_id: 1, done: false}})
		await run({id: 1, done: true})
		expect(boardKeys.map(entered)).toEqual([['2026-11-07T12:00:00.000Z', old], ['2026-11-07T12:00:00.000Z', old]])
		// a filter-mode board carries no time in the bucket and must not gain one
		expect(entered(filterBoard)).toEqual([undefined])
	})

	it('keeps the time in the bucket when completing a task that stays done', async () => {
		const client = new QueryClient()
		const old = '2026-10-01T00:00:00Z'
		client.setQueryData(kanbanKeys.board(1, 2), {
			buckets: [{id: 3, count: 1, tasks: [{id: 1, done: false, bucket_entered_at: old}]}],
			pages: {3: 1},
		})
		sdk.patchTasksRead.mockResolvedValue({data: {id: 1, project_id: 1, done: true}})
		await client.getMutationCache()
			.build(client, updateTaskMutationOptions())
			.execute({id: 1, done: true})
		expect(client.getQueryData<BoardData>(kanbanKeys.board(1, 2))?.buckets[0].tasks[0].bucket_entered_at).toBe(old)
	})

	it('inserts a created card into a scrolled board without refetching it, while lists still refetch', async () => {
		const {client, board, list, unsubscribe} = await seedScrolledBoard()
		sdk.tasksCreate.mockResolvedValue({data: {id: 99, title: 'new', project_id: 1, bucket_id: 3}})
		await client.getMutationCache()
			.build(client, createTaskMutationOptions())
			.execute({title: 'new', project_id: 1, bucket_id: 3})
		const data = client.getQueryData<BoardData>(board.queryKey)!
		// The bucket is fully loaded, so the new card is appended below the last one.
		expect(data.buckets[0].tasks[30]).toMatchObject({id: 99, bucket_id: 3})
		expect(data.buckets[0].tasks).toHaveLength(31)
		expect(data.buckets[0].count).toBe(31)
		expect(data.pages).toEqual({3: 2})
		expect(sdk.projectViewBucketsTasksList).toHaveBeenCalledOnce()
		expect(sdk.projectTasksList).toHaveBeenCalledTimes(2)
		expect(client.getQueryState(board.queryKey)?.isInvalidated).toBe(true)
		expect(client.getQueryState(list.queryKey)?.isInvalidated).toBe(false)
		unsubscribe()
	})

	it('drops a deleted card from a scrolled board without refetching it', async () => {
		const {client, board, unsubscribe} = await seedScrolledBoard()
		sdk.tasksDelete.mockResolvedValue({})
		await client.getMutationCache()
			.build(client, deleteTaskMutationOptions())
			.execute(1)
		const data = client.getQueryData<BoardData>(board.queryKey)!
		expect(data.buckets[0].tasks.map(task => task.id)).not.toContain(1)
		expect(data.buckets[0].count).toBe(29)
		expect(data.pages).toEqual({3: 2})
		expect(sdk.projectViewBucketsTasksList).toHaveBeenCalledOnce()
		expect(sdk.projectTasksList).toHaveBeenCalledTimes(2)
		unsubscribe()
	})

	it('marks the trash and time entries stale after deleting a task', async () => {
		const client = new QueryClient()
		client.setQueryData(trashKeys.taskList(1), {
			items: [],
			page: 1,
			per_page: 50,
			total: 0,
			total_pages: 0,
		})
		client.setQueryData(timeEntryKeys.list('', 'UTC', 1), {
			items: [],
			page: 1,
			per_page: 50,
			total: 0,
			total_pages: 0,
		})
		sdk.tasksDelete.mockResolvedValue({})
		await client.getMutationCache()
			.build(client, deleteTaskMutationOptions())
			.execute(5)
		expect(sdk.tasksDelete).toHaveBeenCalledWith({path: {task: 5}})
		expect(client.getQueryState(trashKeys.taskList(1))?.isInvalidated).toBe(true)
		expect(client.getQueryState(timeEntryKeys.list('', 'UTC', 1))?.isInvalidated).toBe(true)
	})

	it('inserts a duplicate into the default bucket of every cached view', async () => {
		const client = await seedDefaultBucketBoards()
		sdk.tasksDuplicate.mockResolvedValue({data: {duplicated_task: {id: 9, project_id: 1, bucket_id: 0}}})
		await client.getMutationCache()
			.build(client, duplicateTaskMutationOptions())
			.execute(1)
		expect(client.getQueryData<BoardData>(kanbanKeys.board(1, 2))?.buckets
			.map(bucket => bucket.tasks.map(task => task.id))).toEqual([[], [9]])
		expect(client.getQueryData<BoardData>(kanbanKeys.board(1, 5))?.buckets[0].tasks
			.map(task => task.id)).toEqual([9])
	})

	it('stamps a created card with now as its time in the bucket', async () => {
		vi.useFakeTimers({toFake: ['Date']})
		vi.setSystemTime(new Date('2026-11-07T12:00:00Z'))
		const client = await seedDefaultBucketBoards()
		sdk.tasksCreate.mockResolvedValue({data: {id: 9, project_id: 1}})
		await client.getMutationCache()
			.build(client, createTaskMutationOptions())
			.execute({title: 'new', project_id: 1})
		expect(client.getQueryData<BoardData>(kanbanKeys.board(1, 2))?.buckets[1].tasks[0].bucket_entered_at)
			.toBe('2026-11-07T12:00:00.000Z')
	})

	it('inserts a done card into the done bucket even when another bucket was requested', async () => {
		const {projectKeys} = await import('./projects')
		const client = await seedDefaultBucketBoards()
		client.setQueryData(projectKeys.detail(1), {
			id: 1,
			views: [{
				id: 2,
				bucket_configuration_mode: 'manual',
				default_bucket_id: 4,
				done_bucket_id: 3,
			}],
		})
		sdk.tasksCreate.mockResolvedValue({
			data: {
				id: 9,
				project_id: 1,
				bucket_id: 4,
				done: true,
			},
		})
		await client.getMutationCache()
			.build(client, createTaskMutationOptions())
			.execute({
				title: 'new',
				project_id: 1,
				bucket_id: 4,
				done: true,
			})
		expect(client.getQueryData<BoardData>(kanbanKeys.board(1, 2))?.buckets
			.map(bucket => bucket.tasks.map(task => task.id))).toEqual([
			[9],
			[],
		])
	})

	it('caches a created card with its stored position in each view', async () => {
		const client = await seedDefaultBucketBoards()
		sdk.tasksCreate.mockResolvedValue({data: {id: 9, project_id: 1, position: 0, positions: [
			{task_id: 9, project_view_id: 2, position: 250},
			{task_id: 9, project_view_id: 5, position: 100},
		]}})
		await client.getMutationCache()
			.build(client, createTaskMutationOptions())
			.execute({title: 'new', project_id: 1})
		expect(client.getQueryData<BoardData>(kanbanKeys.board(1, 2))?.buckets[1].tasks[0].position).toBe(250)
		expect(client.getQueryData<BoardData>(kanbanKeys.board(1, 5))?.buckets[0].tasks[0].position).toBe(100)
	})

	it('keeps the input order of a bulk batch by inserting it front to back', async () => {
		const client = await seedDefaultBucketBoards()
		sdk.tasksBulkCreate.mockImplementation(({body}) => ({
			data: {
				tasks: body.tasks.map((task: Task, index: number) => ({
					...task,
					id: 20 + index,
					project_id: 1,
				})),
			},
		}))
		await client.getMutationCache()
			.build(client, bulkCreateTasksMutationOptions())
			.execute([
				{title: 'a', project_id: 1},
				{title: 'b', project_id: 1},
			])
		expect(client.getQueryData<BoardData>(kanbanKeys.board(1, 2))?.buckets[1]).toMatchObject({
			count: 2,
			tasks: [{id: 20}, {id: 21}],
		})
	})

	it('leaves a filter-configured board to its stale mark', async () => {
		const {projectKeys} = await import('./projects')
		const client = new QueryClient()
		const filtered = kanbanKeys.board(1, 2)
		const manual = kanbanKeys.board(1, 5)
		const board = {buckets: [normalizeBucket({id: 3, count: 0, tasks: []})], pages: {3: 1}}
		client.setQueryData(projectKeys.detail(1), {
			id: 1,
			views: [
				{id: 2, bucket_configuration_mode: 'filter'},
				{id: 5, bucket_configuration_mode: 'manual'},
			],
		})
		client.setQueryData(filtered, board)
		client.setQueryData(manual, {
			buckets: [normalizeBucket({id: 6, count: 0, tasks: []})],
			pages: {6: 1},
		})
		sdk.tasksCreate.mockResolvedValue({data: {id: 99, project_id: 1}})
		await client.getMutationCache()
			.build(client, createTaskMutationOptions())
			.execute({title: 'new', project_id: 1})
		expect(client.getQueryData<BoardData>(filtered)).toEqual(board)
		expect(client.getQueryState(filtered)?.isInvalidated).toBe(true)
		expect(client.getQueryData<BoardData>(manual)?.buckets[0].tasks.map(task => task.id)).toEqual([99])
	})

	it('refetches the open boards a created card cannot be patched into', async () => {
		const {projectKeys} = await import('./projects')
		const client = new QueryClient()
		client.setQueryData(projectKeys.detail(1), {
			id: 1,
			views: [
				{
					id: 2,
					bucket_configuration_mode: 'filter',
				},
				{
					id: 5,
					bucket_configuration_mode: 'manual',
					default_bucket_id: 6,
				},
			],
		})
		const emptyBoard = () => Promise.resolve({
			buckets: [normalizeBucket({
				id: 6,
				count: 0,
				tasks: [],
			})],
			pages: {6: 1},
		})
		const readFilterView = vi.fn(emptyBoard)
		const readSearched = vi.fn(emptyBoard)
		const readPlain = vi.fn(emptyBoard)
		const searched = kanbanKeys.board(1, 5, {q: 'milk'})
		const plain = kanbanKeys.board(1, 5)
		const observers = [
			new QueryObserver(client, {
				queryKey: kanbanKeys.board(1, 2),
				queryFn: readFilterView,
			}),
			new QueryObserver(client, {
				queryKey: searched,
				queryFn: readSearched,
			}),
			new QueryObserver(client, {
				queryKey: plain,
				queryFn: readPlain,
			}),
		].map(observer => observer.subscribe(() => {}))
		await vi.waitFor(() => {
			expect(client.getQueryData(kanbanKeys.board(1, 2))).toBeDefined()
			expect(client.getQueryData(searched)).toBeDefined()
			expect(client.getQueryData(plain)).toBeDefined()
		})
		sdk.tasksCreate.mockResolvedValue({data: {id: 99, project_id: 1}})
		sdk.projectTasksList.mockResolvedValue({data: {items: [], total: 0}})

		await client.getMutationCache()
			.build(client, createTaskMutationOptions())
			.execute({title: 'new', project_id: 1})
		observers.forEach(stop => stop())

		expect(readFilterView).toHaveBeenCalledTimes(2)
		expect(readSearched).toHaveBeenCalledTimes(2)
		expect(client.getQueryData<BoardData>(searched)?.buckets[0].tasks).toEqual([])
		expect(readPlain).toHaveBeenCalledTimes(1)
		expect(client.getQueryData<BoardData>(plain)?.buckets[0].tasks.map(task => task.id)).toEqual([99])
	})

	it('uses the server position without resetting loaded bucket pages when toggling done', async () => {
		const {projectKeys} = await import('./projects')
		const client = new QueryClient()
		const detail = taskKeys.detail(1, ['buckets'])
		const key = kanbanKeys.board(1, 2)
		client.setQueryData(projectKeys.detail(1), {
			id: 1,
			views: [{id: 2, done_bucket_id: 4, default_bucket_id: 3}],
		})
		client.setQueryData(key, {
			buckets: [
				{
					id: 3,
					project_view_id: 2,
					title: 'To-Do',
					count: 1,
					tasks: [{id: 1, done: false, position: 250}],
				},
				{
					id: 4,
					project_view_id: 2,
					title: 'Done',
					count: 60,
					tasks: [{id: 2, done: true, position: 100}],
				},
			],
			pages: {3: 1, 4: 2},
		})
		client.setQueryData(detail, {
			id: 1,
			done: false,
			buckets: [{id: 3, project_view_id: 2, title: 'To-Do'}],
		})
		sdk.patchTasksRead.mockResolvedValue({
			data: {
				id: 1,
				project_id: 1,
				done: true,
				positions: [
					{task_id: 1, project_view_id: 5, position: 75},
					{task_id: 1, project_view_id: 2, position: 50},
				],
			},
		})
		await client.getMutationCache()
			.build(client, updateTaskMutationOptions())
			.execute({id: 1, done: true})
		expect(client.getQueryData<Task>(detail)?.buckets).toMatchObject([
			{id: 4, project_view_id: 2, title: 'Done'},
		])
		expect(client.getQueryData<BoardData>(key)).toMatchObject({
			buckets: [
				{count: 0, tasks: []},
				{count: 61, tasks: [{id: 1, position: 50}, {id: 2, position: 100}]},
			],
			pages: {3: 1, 4: 2},
		})
		sdk.patchTasksRead.mockResolvedValue({data: {id: 1, project_id: 1, done: false}})
		await client.getMutationCache()
			.build(client, updateTaskMutationOptions())
			.execute({id: 1, done: false})
		expect(client.getQueryData<Task>(detail)?.buckets).toMatchObject([
			{id: 3, project_view_id: 2, title: 'To-Do'},
		])
	})

	it.each([100, undefined])('uses rank order for reversed completion responses with old rank %s', async oldRank => {
		const {projectKeys} = await import('./projects')
		const client = new QueryClient()
		const key = kanbanKeys.board(1, 2)
		client.setQueryData(projectKeys.detail(1), {
			id: 1,
			views: [{id: 2, done_bucket_id: 4}],
		})
		client.setQueryData(key, {
			buckets: [
				normalizeBucket({
					id: 3,
					count: 2,
					tasks: [
						{id: 1, position: 250},
						{id: 2, position: 300},
					],
				}),
				normalizeBucket({
					id: 4,
					count: 1,
					tasks: [{id: 3, done: true, position: oldRank}],
				}),
			],
			pages: {3: 1, 4: 1},
		})
		let resolveFirst!: (response: {data: Task}) => void
		sdk.patchTasksRead
			.mockImplementationOnce(() => new Promise<{data: Task}>(resolve => { resolveFirst = resolve }))
			.mockResolvedValueOnce({
				data: {
					id: 2,
					project_id: 1,
					done: true,
					positions: [{task_id: 2, project_view_id: 2, position: 25}],
				},
			})
		const complete = (id: number) => client.getMutationCache()
			.build(client, updateTaskMutationOptions())
			.execute({id, done: true})

		const first = complete(1)
		await vi.waitFor(() => expect(sdk.patchTasksRead).toHaveBeenCalledTimes(1))
		await complete(2)
		resolveFirst({
			data: {
				id: 1,
				project_id: 1,
				done: true,
				positions: [{task_id: 1, project_view_id: 2, position: 50}],
			},
		})
		await first

		expect(client.getQueryData<BoardData>(key)?.buckets[1].tasks).toMatchObject([
			{id: 2, position: 25},
			{id: 1, position: 50},
			{id: 3, position: oldRank ?? 0},
		])
	})

	it.each([
		{position: 50, rebalanced: false},
		{position: 1000, rebalanced: true},
	])('reorders a card already in Done with rebalance=$rebalanced and keeps metadata', async placement => {
		const {projectKeys} = await import('./projects')
		const client = new QueryClient()
		const board = kanbanQuery(1, 2)
		const entered = '2026-10-01T00:00:00Z'
		client.setQueryData(projectKeys.detail(1), {
			id: 1,
			views: [{id: 2, done_bucket_id: 4}],
		})
		sdk.projectViewBucketsTasksList.mockResolvedValueOnce({data: {
			items: [{
				id: 4,
				count: 2,
				tasks: [
					{id: 2, done: true, position: 100},
					{id: 1, done: false, position: 250, bucket_entered_at: entered},
				],
			}],
		}})
		await client.fetchQuery(board)
		const otherPosition = placement.rebalanced ? 1500 : 100
		sdk.projectViewBucketsTasksList.mockResolvedValue({data: {
			items: [{
				id: 4,
				count: 2,
				tasks: [
					{id: 1, done: true, position: placement.position, bucket_entered_at: entered},
					{id: 2, done: true, position: otherPosition},
				],
			}],
		}})
		sdk.patchTasksRead.mockResolvedValue({
			data: {
				id: 1,
				project_id: 1,
				done: true,
				positions: [{task_id: 1, project_view_id: 2, ...placement}],
			},
		})

		await client.getMutationCache()
			.build(client, updateTaskMutationOptions())
			.execute({id: 1, done: true})

		expect(client.getQueryData<BoardData>(board.queryKey)).toMatchObject({
			buckets: [{
				count: 2,
				tasks: [
					{id: 1, done: true, position: placement.position, bucket_entered_at: entered},
					{id: 2, position: otherPosition},
				],
			}],
			pages: {4: 1},
		})
	})

	it('uses the server position only for secondary boards after a drop in Done', async () => {
		const {projectKeys} = await import('./projects')
		const client = new QueryClient()
		const activeKey = kanbanKeys.board(1, 2)
		const secondaryKey = kanbanKeys.board(1, 5)
		client.setQueryData(projectKeys.detail(1), {
			id: 1,
			views: [
				{id: 2, done_bucket_id: 4, default_bucket_id: 3},
				{id: 5, done_bucket_id: 7, default_bucket_id: 6},
			],
		})
		const card = {id: 1, project_id: 1, position: 250}
		client.setQueryData(activeKey, {
			buckets: [
				normalizeBucket({id: 3, count: 1, tasks: [card]}),
				normalizeBucket({id: 4, count: 0, tasks: []}),
			],
			pages: {3: 1, 4: 1},
		})
		client.setQueryData(secondaryKey, {
			buckets: [
				normalizeBucket({id: 6, count: 1, tasks: [card]}),
				normalizeBucket({id: 7, count: 1, tasks: [{id: 2, position: 100}]}),
			],
			pages: {6: 1, 7: 1},
		})
		sdk.taskBucketUpdate.mockResolvedValue({
			data: {
				bucket_id: 4,
				task: {
					...card,
					done: true,
					positions: [{task_id: 1, project_view_id: 5, position: 50}],
				},
			},
		})

		await client.getMutationCache()
			.build(client, moveTaskMutationOptions())
			.execute({project: 1, view: 2, bucket: 4, task: card})

		expect(client.getQueryData<BoardData>(activeKey)?.buckets[1].tasks)
			.toMatchObject([{id: 1, position: 250}])
		expect(client.getQueryData<BoardData>(secondaryKey)?.buckets)
			.toMatchObject([
				{count: 0, tasks: []},
				{count: 2, tasks: [{id: 1, position: 50}, {id: 2, position: 100}]},
			])
	})

	it('renames the done bucket on a detail opened without a board from the cached bucket list', async () => {
		const {projectKeys} = await import('./projects')
		const client = new QueryClient()
		const detail = taskKeys.detail(1, ['buckets'])
		const queryFn = vi.fn(() => ({
			id: 1,
			project_id: 1,
			done: false,
			buckets: [{id: 3, project_view_id: 2, title: 'To-Do'}],
		}))
		const unsubscribe = new QueryObserver(client, {queryKey: detail, queryFn}).subscribe(() => {})
		await vi.waitFor(() => expect(queryFn).toHaveBeenCalledTimes(1))
		client.setQueryData(projectKeys.detail(1), {
			id: 1,
			views: [{id: 2, default_bucket_id: 3, done_bucket_id: 4}],
		})
		client.setQueryData(bucketKeys.list(1, 2), [
			{id: 3, project_view_id: 2, title: 'To-Do'},
			{id: 4, project_view_id: 2, title: 'Done'},
		])
		sdk.patchTasksRead.mockResolvedValue({data: {id: 1, project_id: 1, done: true}})
		await client.getMutationCache()
			.build(client, updateTaskMutationOptions())
			.execute({id: 1, done: true})
		expect(client.getQueryData<Task>(detail)?.buckets).toMatchObject([
			{id: 4, project_view_id: 2, title: 'Done'},
		])
		expect(queryFn).toHaveBeenCalledTimes(1)
		expect(sdk.projectViewBucketsTasksList).not.toHaveBeenCalled()
		expect(sdk.bucketsList).not.toHaveBeenCalled()
		unsubscribe()
	})
})
