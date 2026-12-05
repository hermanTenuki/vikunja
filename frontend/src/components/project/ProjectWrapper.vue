<template>
	<div
		class="loader-container"
		:class="{
			'is-loading': isLoadingProject,
			'is-archived': currentProject.is_archived,
			'has-compact-view-actions': showCompactActions,
		}"
	>
		<h1 class="project-title-print">
			{{ getProjectTitle(currentProject) }}
		</h1>

		<div
			v-show="$slots.header || (!showCompactActions && (views.length > 1 || canFilter))"
			ref="switchViewContainerRef"
			class="view-toolbar d-print-none"
			:class="{
				'switch-view-container': !showCompactActions,
				'is-justify-content-flex-end': showCompactActions || views.length <= 1,
			}"
		>
			<!-- Dropdown mode when buttons overflow -->
			<Dropdown
				v-if="!showCompactActions && isOverflowing && views.length > 1"
				class="switch-view-dropdown"
			>
				<template #trigger="{ toggleOpen, open }">
					<SwitchView
						:is="BaseButton"
						class="switch-view-dropdown-trigger"
						:aria-expanded="open"
						@click="toggleOpen"
					>
						{{ activeViewTitle }}
						<Icon
							icon="chevron-down"
							class="dropdown-icon"
						/>
					</SwitchView>
				</template>
				<template #default="{ close }">
					<div @click="close">
						<DropdownItem
							v-for="view in views"
							:key="view.id"
							:to="getViewRoute(view)"
							:class="{'is-active': view.id === viewId}"
						>
							{{ getViewTitle(view) }}
						</DropdownItem>
					</div>
				</template>
			</Dropdown>

			<!-- Inline buttons, hidden when overflowing but kept in DOM for width measurement -->
			<SwitchView
				v-if="!showCompactActions && views.length > 1"
				ref="switchViewRef"
				:class="{'switch-view--hidden': isOverflowing || !overflowChecked}"
				:aria-hidden="isOverflowing || undefined"
			>
				<BaseButton
					v-for="view in views"
					:key="view.id"
					class="switch-view-button"
					:class="{'is-active': view.id === viewId}"
					:to="getViewRoute(view)"
					:tabindex="isOverflowing ? -1 : undefined"
				>
					{{ getViewTitle(view) }}
				</BaseButton>
			</SwitchView>
			<div
				v-if="$slots.header || canFilter"
				v-show="$slots.header || !showCompactActions"
				class="filter-container"
			>
				<slot name="header" />
				<FilterPopup
					v-if="canFilter && filterParams"
					ref="filterPopup"
					:model-value="filterParams"
					:project-id
					:view-id
					:hide-trigger="showCompactActions"
					@update:modelValue="$emit('update:filterParams', $event)"
				/>
			</div>
		</div>
		<Teleport
			v-if="showCompactActions && projectViewActionsTarget && (views.length > 1 || canFilter)"
			:to="projectViewActionsTarget"
		>
			<Dropdown
				:key="viewId"
				class="d-print-none"
			>
				<template #trigger="{toggleOpen, open}">
					<BaseButton
						ref="viewActionsTrigger"
						class="view-actions-trigger"
						:class="{'has-active-filters': hasActiveFilters}"
						:aria-label="$t('project.views.viewActions')"
						:aria-description="hasActiveFilters ? $t('filters.applied') : undefined"
						:aria-expanded="open"
						:title="$t('project.views.viewActions')"
						@click="toggleOpen"
					>
						<Icon icon="layer-group" />
						<Icon
							icon="chevron-down"
							class="dropdown-icon"
						/>
					</BaseButton>
				</template>
				<template #default="{close}">
					<template v-if="views.length > 1">
						<DropdownItem
							v-for="view in views"
							:key="view.id"
							:to="getViewRoute(view)"
							:class="{'is-active': view.id === viewId}"
							:aria-current="view.id === viewId ? 'page' : undefined"
							@click.capture="selectCompactView($event, view, close)"
						>
							{{ getViewTitle(view) }}
						</DropdownItem>
						<hr
							v-if="canFilter"
							class="dropdown-divider"
						>
					</template>
					<DropdownItem
						v-if="canFilter"
						icon="filter"
						@click="openCompactFilters(close)"
					>
						{{ $t('filters.title') }}
					</DropdownItem>
				</template>
			</Dropdown>
		</Teleport>

		<CustomTransition name="fade">
			<Message
				v-if="currentProject.is_archived"
				variant="warning"
				class="mbe-4"
			>
				{{ $t('project.archivedMessage') }}
			</Message>
		</CustomTransition>

		<slot
			v-if="!isLoadingProject"
			:is-compact="showCompactActions"
		/>
	</div>
</template>

<script setup lang="ts">
import {computed, ref, watch, nextTick, onMounted, onActivated, onDeactivated} from 'vue'
import {unrefElement, useMediaQuery, useResizeObserver} from '@vueuse/core'
import {useI18n} from 'vue-i18n'
import {useRouter} from 'vue-router'

import BaseButton from '@/components/base/BaseButton.vue'
import Dropdown from '@/components/misc/Dropdown.vue'
import DropdownItem from '@/components/misc/DropdownItem.vue'
import Icon from '@/components/misc/Icon'
import Message from '@/components/misc/Message.vue'
import CustomTransition from '@/components/misc/CustomTransition.vue'
import SwitchView from '@/components/misc/SwitchView.vue'
import FilterPopup from '@/components/project/partials/FilterPopup.vue'

import {getProjectTitle} from '@/helpers/getProjectTitle'
import {useTitle} from '@/composables/useTitle'

import {useViewFiltersStore} from '@/stores/viewFilters'
import {useCurrentProject} from '@/composables/useCurrentProject'
import {useProjectViewActionsTarget} from '@/composables/useProjectViewActionsTarget'
import {captureFocus} from '@/composables/useFocusAfterRemoval'

import type {ProjectView} from '@/client/generated'
import {isSavedFilterProject, normalizeProject} from '@/client/queries/projects'
import type {TaskFilterParams} from '@/client/queries/tasks'

const props = defineProps<{
	isLoadingProject: boolean,
	projectId: number,
	viewId: number,
	filterParams?: TaskFilterParams,
}>()

defineEmits<{
	'update:filterParams': [value: TaskFilterParams],
}>()

defineSlots<{
	default?: (props: {isCompact: boolean}) => unknown,
	header?: () => unknown,
}>()

const {t} = useI18n()
const router = useRouter()

const viewFiltersStore = useViewFiltersStore()
const {currentProject: queriedProject} = useCurrentProject()

const canFilter = computed(() => !!props.filterParams && !isSavedFilterProject({id: props.projectId}))
const hasActiveFilters = computed(() => !!(props.filterParams?.filter || props.filterParams?.q))
const filterPopup = ref<InstanceType<typeof FilterPopup>>()

const projectViewActionsTarget = useProjectViewActionsTarget()
const viewActionsTrigger = ref<InstanceType<typeof BaseButton>>()
const isActive = ref(true)
// Bulma starts the desktop layout at 1024px. Touch-only tablets can be wider in landscape.
const prefersCompactControls = useMediaQuery('(max-width: 1023px), (hover: none) and (pointer: coarse)')
const showCompactActions = computed(() =>
	isActive.value && prefersCompactControls.value && projectViewActionsTarget.value !== null,
)

onActivated(() => { isActive.value = true })
onDeactivated(() => { isActive.value = false })

function openCompactFilters(close: () => void) {
	close()
	// Modal restores the element focused just before it opens.
	viewActionsTrigger.value?.focus()
	filterPopup.value?.open()
}

async function selectCompactView(event: MouseEvent, view: ProjectView, close: () => void) {
	if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) {
		return
	}

	close()
	viewActionsTrigger.value?.focus()
	if (event.detail !== 0) {
		return
	}

	// Await keyboard navigation because switching view kinds replaces the trigger.
	event.preventDefault()
	const restoreFocus = captureFocus()
	await router.push(getViewRoute(view))
	requestAnimationFrame(() => {
		void restoreFocus(() => projectViewActionsTarget.value?.querySelector<HTMLElement>('.view-actions-trigger'))
	})
}

const switchViewContainerRef = ref<HTMLElement>()
const switchViewRef = ref<InstanceType<typeof SwitchView>>()
const isOverflowing = ref(false)
const overflowChecked = ref(false)

function checkOverflow() {
	const switchView = unrefElement(switchViewRef)
	const containerWidth = switchViewContainerRef.value?.clientWidth
	if (!switchView || !containerWidth) {
		return
	}
	const buttonsWidth = switchView.scrollWidth
	isOverflowing.value = buttonsWidth > containerWidth
	overflowChecked.value = true
}

onMounted(() => {
	checkOverflow()
})

useResizeObserver(switchViewContainerRef, () => {
	requestAnimationFrame(() => checkOverflow())
})

const currentProject = computed(() => queriedProject.value ?? normalizeProject({id: 0}))
useTitle(() => currentProject.value?.id ? getProjectTitle(currentProject.value) : '')

const views = computed(() => currentProject.value.views)

const activeViewTitle = computed(() => {
	const activeView = views.value.find((view: ProjectView) => view.id === props.viewId)
	return activeView ? getViewTitle(activeView) : ''
})

// Re-check overflow when views change
watch([views, showCompactActions], () => {
	nextTick(() => checkOverflow())
})

function getViewTitle(view: ProjectView) {
	switch (view.title) {
		case 'List':
			return t('project.list.title')
		case 'Gantt':
			return t('project.gantt.title')
		case 'Table':
			return t('project.table.title')
		case 'Kanban':
			return t('project.kanban.title')
	}

	return view.title ?? ''
}

function getViewRoute(view: ProjectView) {
	const viewId = view.id ?? 0
	const storedQuery = viewFiltersStore.getViewQuery(viewId)
	return {
		name: 'project.view',
		params: {projectId: props.projectId, viewId},
		query: storedQuery,
	}
}
</script>

<style lang="scss" scoped>
:deep(.card.project-view-card) {
	margin-block-end: 0;
}

.view-toolbar {
	position: relative;
	min-block-size: $switch-view-height;
	margin-block-end: 1rem;
	
	display: flex;
	justify-content: space-between;
	align-items: center;	
	gap: 1rem;
	
	@media screen and (max-width: $tablet) {
		justify-content: center;
		flex-direction: column;
	}
}

.filter-container {
	display: flex;
	align-items: center;
	gap: .5rem;
}

.switch-view--hidden {
	position: absolute;
	visibility: hidden;
	pointer-events: none;
	white-space: nowrap;
	inset-inline-start: 0;
	inset-inline-end: 0;
	overflow: hidden;
}

.switch-view-dropdown-trigger {
	cursor: pointer;
	display: inline-flex;
	align-items: center;
	gap: .25rem;
	font-weight: bold;
	color: var(--switch-view-color);
	background: var(--switch-view-active-background);
}

.dropdown-icon {
	font-size: .6rem;
}

.view-actions-trigger {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	gap: .25rem;
	min-inline-size: 2.75rem;
	min-block-size: 2.75rem;
	color: var(--text);
	position: relative;

	&.has-active-filters::after {
		content: '';
		position: absolute;
		inset-block-start: calc(50% - .8rem);
		inset-inline-end: .25rem;
		inline-size: .5rem;
		block-size: .5rem;
		border-radius: 50%;
		background: var(--primary);
	}
}

// FIXME: this should be in notification and set via a prop
.is-archived .notification.is-warning {
	margin-block-end: 1rem;
}

.project-title-print {
	display: none;
	font-size: 1.75rem;
	text-align: center;
	margin-block-end: .5rem;

	@media print {
		display: block;
	}
}
</style>
