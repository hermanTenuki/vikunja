<template>
	<RouterLink
		v-cy="'homeAttentionCard'"
		:to="{name: 'task.detail', params: {id: card.task.id}}"
		class="home-attention-card"
		:class="{'is-asleep': sleepDays > 0}"
		:data-task-id="card.task.id"
	>
		<span class="home-attention-card__meta">
			<span
				class="home-attention-card__badge home-attention-card__bucket"
				data-cy="homeAttentionBucket"
			>
				{{ card.bucket.title }}
			</span>
			<span class="home-attention-card__project">{{ card.project.title }}</span>
			<SleepBadge
				v-if="sleepDays > 0"
				class="home-attention-card__badge home-attention-card__sleep"
				:start-date="card.task.start_date!"
				:days="sleepDays"
			/>
		</span>
		<span class="home-attention-card__title">{{ card.task.title }}</span>
		<span class="home-attention-card__footer">
			<PriorityLabel
				class="home-attention-card__badge"
				:priority="card.task.priority"
				:show-all="true"
			/>
			<DueDateBadge
				v-if="dueLevel && sleepDays === 0"
				class="home-attention-card__badge home-attention-card__due"
				:due-date="card.task.due_date!"
				:level="dueLevel"
			/>
			<ChecklistSummary
				class="home-attention-card__badge"
				:task="card.task"
			/>
			<CommentCount
				class="home-attention-card__badge"
				:task="card.task"
			/>
			<span
				v-if="sleepDays === 0 && timeInBucket"
				v-tooltip="timeInBucketTooltip"
				class="home-attention-card__badge home-attention-card__age"
				data-cy="homeAttentionAge"
				role="img"
				:aria-label="timeInBucketTooltip"
			>
				<Icon :icon="['far', 'clock']" />
				{{ timeInBucket }}
			</span>
		</span>
	</RouterLink>
</template>

<script lang="ts" setup>
import {computed} from 'vue'
import {useI18n} from 'vue-i18n'

import Icon from '@/components/misc/Icon'
import DueDateBadge from '@/components/tasks/partials/DueDateBadge.vue'
import SleepBadge from '@/components/tasks/partials/SleepBadge.vue'
import PriorityLabel from '@/components/tasks/partials/PriorityLabel.vue'
import ChecklistSummary from '@/components/tasks/partials/ChecklistSummary.vue'
import CommentCount from '@/components/tasks/partials/CommentCount.vue'

import {useGlobalNow} from '@/composables/useGlobalNow'
import type {AttentionCard} from '@/composables/useHomeBoards'
import {taskDueLevel} from '@/helpers/taskDueLevel'
import {taskSleepDays} from '@/helpers/taskSleep'
import {formatDateLong} from '@/helpers/time/formatDate'
import {formatShortDuration} from '@/helpers/time/formatShortDuration'

const props = defineProps<{
	card: AttentionCard,
}>()

const {t, locale} = useI18n({useScope: 'global'})
const {now} = useGlobalNow()

const enteredAt = computed(() => props.card.task.bucket_entered_at)
const timeInBucket = computed(() => enteredAt.value
	? formatShortDuration(new Date(enteredAt.value), now.value, locale.value)
	: '')
const timeInBucketTooltip = computed(() => enteredAt.value
	? t('project.kanban.timeInBucket', {date: formatDateLong(enteredAt.value)})
	: '')
const sleepDays = computed(() => taskSleepDays(props.card.task, now.value))

const dueLevel = computed(() => taskDueLevel(props.card.task, now.value))
</script>

<style lang="scss" scoped>
.home-attention-card {
	display: flex;
	flex-direction: column;
	gap: .375rem;
	min-block-size: 44px;
	padding: .75rem;
	background: var(--white);
	border: 1px solid var(--grey-200);
	border-radius: $radius;
	box-shadow: var(--shadow-xs);
	color: var(--text);
	text-decoration: none;
	text-align: start;

	&:hover {
		border-color: var(--primary);
	}

	&.is-asleep:not(:hover, :focus-visible) {
		opacity: .5;
	}
}

.home-attention-card__sleep {
	margin-inline-start: auto;
}

.home-attention-card__meta,
.home-attention-card__footer {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: .375rem .5rem;
	font-size: .8rem;
}

.home-attention-card__footer {
	margin-block-start: auto;

	.home-attention-card__badge {
		min-block-size: 1.5rem; // Match the priority and icon badges in the Kanban footer.
	}
}

.home-attention-card .home-attention-card__badge {
	@include compact-task-badge;

	display: inline-flex;
	align-items: center;
	gap: .25rem;
	font-size: inherit;
}

.home-attention-card__badge.checklist-summary :deep(svg) {
	margin-inline-end: 0;
}

.home-attention-card__bucket {
	background: hsla(var(--primary-hsl), .15);
	color: var(--primary);
	font-weight: 600;
	overflow-wrap: anywhere;
}

.home-attention-card__project {
	color: var(--text-muted);
}

.home-attention-card__age {
	margin-inline-start: auto;
	background: var(--grey-100);
	white-space: nowrap;
}

.home-attention-card__title {
	font-weight: 600;
	word-break: break-word;
}
</style>
