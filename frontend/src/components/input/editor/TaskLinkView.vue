<template>
	<NodeViewWrapper
		as="span"
		class="task-link"
		:class="{'task-link--selected': selected}"
	>
		<TaskLinkPill
			:href="node.attrs.href"
			@open="open"
		/>
	</NodeViewWrapper>
</template>

<script lang="ts" setup>
import {nodeViewProps, NodeViewWrapper} from '@tiptap/vue-3'
import {useRoute, useRouter} from 'vue-router'

import type {Task as ITask} from '@/client/generated'
import {parseTaskCommentId} from '@/helpers/parseTaskCommentId'
import TaskLinkPill from './TaskLinkPill.vue'

const props = defineProps(nodeViewProps)
const router = useRouter()
const route = useRoute()

// Checked at click time: node views are not re-rendered when the editor
// toggles editable. In edit mode the pill only selects, like a mention.
function open(task: ITask, commentHash?: string) {
	if (props.editor.isEditable) {
		return
	}
	const sameTask = route.name === 'task.detail' && Number(route.params.id) === task.id
	const updateCurrentCard = sameTask && (commentHash !== undefined || parseTaskCommentId(route.hash) !== null)
	const currentBackdrop = commentHash || updateCurrentCard ? router.options.history.state.backdropView : undefined
	const backdropView = typeof currentBackdrop === 'string'
		? currentBackdrop
		: updateCurrentCard ? undefined : route.fullPath
	router.push({
		name: 'task.detail',
		params: {id: task.id},
		...(commentHash ? {hash: commentHash} : {}),
		...(updateCurrentCard ? {
			query: route.query,
			replace: true,
			force: commentHash === route.hash,
		} : {}),
		state: backdropView ? {backdropView} : undefined,
	})
}
</script>

<style lang="scss">
.tiptap .task-link {
	display: inline;

	&--selected .task-link-pill--task {
		outline: 2px solid var(--primary);
		outline-offset: 1px;
	}
}
</style>
