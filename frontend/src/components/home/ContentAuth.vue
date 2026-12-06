<template>
	<AppHeader
		v-show="!kanbanExpanded"
		:class="{'kanban-app-header': canExpandKanban}"
	/>
	<div
		class="content-auth"
		:class="{'is-kanban-expanded': kanbanExpanded}"
	>
		<BaseButton
			v-show="showMenu"
			:aria-label="$t('navigation.closeSidebar')"
			class="menu-hide-button d-print-none"
			@click="baseStore.setMenuActive(false)"
		>
			<Icon icon="times" />
		</BaseButton>
		<div
			class="app-container"
			:class="{'has-background': background || blurHash}"
			:style="{'background-image': blurHash && `url(${blurHash})`}"
		>
			<div
				:class="{'is-visible': background}"
				class="app-container-background background-fade-in d-print-none"
				:style="{
					'background-image': background && `url(${background})`,
					'filter': backgroundBrightness ? `brightness(${backgroundBrightness}%)` : undefined
				}"
			/>
			<Navigation
				v-show="!kanbanExpanded"
				class="d-print-none"
			/>
			<main
				id="main-content"
				tabindex="-1"
				class="app-content"
				:class="[
					{ 'is-menu-enabled': showMenu, 'can-expand-kanban': canExpandKanban },
					$route.name,
				]"
				:style="{'--sidebar-width': sidebarWidthStyle}"
			>
				<BaseButton
					v-show="showMenu"
					:aria-label="$t('navigation.closeSidebar')"
					class="mobile-overlay d-print-none"
					@click="baseStore.setMenuActive(false)"
				/>
				<BaseButton
					v-if="canExpandKanban"
					class="kanban-expand-button d-print-none"
					:aria-label="kanbanExpandLabel"
					:title="kanbanExpandLabel"
					@click="kanbanExpanded = !kanbanExpanded"
				>
					<Icon :icon="kanbanExpanded ? 'compress' : 'expand'" />
				</BaseButton>

				<QuickActions />

				<RouterView
					v-slot="{ Component }"
					:route="routeWithModal"
				>
					<keep-alive :include="['project.view']">
						<component :is="Component" />
					</keep-alive>
				</RouterView>

				<Modal
					:enabled="typeof currentModal !== 'undefined'"
					variant="scrolling"
					class="task-detail-view-modal"
					:aria-label="$t('task.detail.title')"
					@close="closeModal()"
				>
					<component
						:is="currentModal"
						@close="closeModal()"
					/>
				</Modal>
			</main>
		</div>
	</div>
</template>

<script lang="ts" setup>
import {watch, computed, ref, onBeforeUnmount} from 'vue'
import {useRoute, useRouter} from 'vue-router'
import {useMediaQuery, useScreenOrientation} from '@vueuse/core'
import {useI18n} from 'vue-i18n'

import AppHeader from '@/components/home/AppHeader.vue'
import Navigation from '@/components/home/Navigation.vue'
import QuickActions from '@/components/quick-actions/QuickActions.vue'
import BaseButton from '@/components/base/BaseButton.vue'

import {useBaseStore} from '@/stores/base'

import {useRouteWithModal} from '@/composables/useRouteWithModal'
import {useRenewTokenOnFocus} from '@/composables/useRenewTokenOnFocus'
import {useSidebarResize} from '@/composables/useSidebarResize'
import {useWebSocket} from '@/composables/useWebSocket'
import {useServerCacheEvents} from '@/composables/useServerCacheEvents'
import {useCurrentProject} from '@/composables/useCurrentProject'
import {useAuthStore} from '@/stores/auth'

const {t} = useI18n({useScope: 'global'})
const authStore = useAuthStore()
const backgroundBrightness = computed(() =>
	authStore.settings?.frontend_settings?.background_brightness,
)

const {sidebarWidthStyle} = useSidebarResize()

const {routeWithModal, currentModal, closeModal} = useRouteWithModal()

const baseStore = useBaseStore()
const background = computed(() => baseStore.background)
const blurHash = computed(() => baseStore.blurHash)

const landscapeViewport = useMediaQuery('(orientation: landscape)')
const {orientation} = useScreenOrientation()
const {userAgent, maxTouchPoints} = navigator
// iPadOS can identify as a Mac in desktop mode. Android phones include Mobile in their UA.
const isTablet = /iPad/i.test(userAgent) || (/Macintosh/i.test(userAgent) && maxTouchPoints > 1) || (
	/Android/i.test(userAgent) && !/Mobi/i.test(userAgent) && maxTouchPoints > 0 &&
	Math.min(screen.width, screen.height) >= 600
)

const {currentProject} = useCurrentProject()
const projectViewPath = computed(() => routeWithModal.value.name === 'project.view' ? routeWithModal.value.path : '')
const canExpandKanban = computed(() => {
	if (!isTablet || !landscapeViewport.value || orientation.value?.startsWith('portrait') || !projectViewPath.value) {
		return false
	}

	const {projectId, viewId} = routeWithModal.value.params
	const project = currentProject.value
	return !!project && project.id === Number(projectId) &&
		project.views.some(view => view.id === Number(viewId) && view.view_kind === 'kanban')
})

const kanbanExpanded = ref(false)
const showMenu = computed(() => baseStore.menuActive && !kanbanExpanded.value)
const kanbanExpandLabel = computed(() => t(kanbanExpanded.value
	? 'project.kanban.restoreLayout'
	: 'project.kanban.expandBoard'))
watch([projectViewPath, canExpandKanban], () => { kanbanExpanded.value = false })

const route = useRoute()
const router = useRouter()

// FIXME: this is really error prone
// Reset the current project highlight in menu if the current route is not project related.
watch(() => route.name as string, (routeName) => {
	if (
		routeName &&
		(
			[
				'home',
				'teams.index',
				'teams.edit',
				'tasks.range',
				'labels.index',
				'migrate.start',
				'projects.index',
			].includes(routeName) ||
			routeName.startsWith('user.settings')
		)
	) {
		baseStore.setCurrentProject(null)
	}
})

// TODO: Reset the title if the page component does not set one itself

useRenewTokenOnFocus()

useServerCacheEvents()
const {connect} = useWebSocket()
connect()

// Listen for task creation from the quick-entry window
const taskUpdateChannel = new BroadcastChannel('vikunja-task-updates')
taskUpdateChannel.onmessage = (event) => {
	if (event.data?.type === 'task-created-open' && event.data?.taskId) {
		router.push({name: 'task.detail', params: {id: event.data.taskId}})
	}
}

onBeforeUnmount(() => {
	taskUpdateChannel.close()
})
</script>

<style lang="scss" scoped>
.menu-hide-button {
	position: fixed;
	inset-block-start: 0.5rem;
	inset-inline-end: 0.5rem;
	z-index: 31;
	inline-size: 3rem;
	block-size: 3rem;
	display: flex;
	justify-content: center;
	align-items: center;
	font-size: 2rem;
	color: var(--grey-400);
	line-height: 1;
	transition: all $transition;

	@media screen and (min-width: $tablet) {
		display: none;
	}

	&:hover,
	&:focus {
		color: var(--grey-600);
	}
}

.app-container {
	min-block-size: calc(100dvh - 65px);

	@media screen and (width < $tablet) {
		padding-block-start: $navbar-height;
	}
}

.app-content {
	--sidebar-width: #{$navbar-width};

	display: flow-root;
	z-index: 10;
	position: relative;
	padding: 1.5rem 0.5rem 0;
	// TODO refactor: DRY `transition-timing-function` with `./Navigation.vue`.
	transition: margin-inline-start $transition-duration;

	@media screen and (width < $tablet) {
		margin-inline-start: 0;
		margin-inline-end: 0;
		min-block-size: calc(100dvh - 4rem);
	}

	@media screen and (min-width: $tablet) {
		padding: $navbar-height + 1.5rem 1.5rem 0 1.5rem;
	}

	&.is-menu-enabled {
		@media screen and (min-width: $tablet) {
			margin-inline-start: var(--sidebar-width);
		}
	}

	// Used to make sure the spinner is always in the middle while loading
	> .loader-container {
		min-block-size: calc(100dvh - #{$navbar-height + 1.5rem + 1rem});
	}

	> :deep(.project-kanban) {
		block-size: calc(100dvh - #{$navbar-height + 1.5rem});
		min-block-size: 0;
	}

	&.can-expand-kanban > :deep(.project-kanban) {
		padding-block-end: var(--bottom-banners-end-height, 0);
	}

	// FIXME: This should be somehow defined inside Card.vue
	.card {
		background: var(--white);
	}
}

.mobile-overlay {
	display: none;
	position: fixed;
	inset-block-start: 0;
	inset-block-end: 0;
	inset-inline-start: 0;
	inset-inline-end: 0;
	block-size: 100vh;
	inline-size: 100vw;
	background: hsla(var(--grey-100-hsl), 0.8);
	z-index: 5;
	opacity: 0;
	transition: all $transition;

	@media screen and (max-width: $tablet) {
		display: block;
		opacity: 1;
	}
}

.content-auth {
	position: relative;
	z-index: 1;
}

.kanban-app-header {
	@media (prefers-reduced-motion: no-preference) {
		opacity: 1;
		transition: opacity 150ms ease-out;

		@starting-style {
			opacity: 0;
		}
	}
}

.is-kanban-expanded {
	.app-container,
	.app-content {
		min-block-size: 100dvh;
		padding: 0;
	}

	.app-content {
		transition: none;

		> :deep(.project-kanban) {
			block-size: 100dvh;

			> .view-toolbar {
				display: none;
			}

			.kanban {
				margin-inline: 0;
				padding-inline: 0.5rem;
			}
		}
	}
}

.kanban-expand-button {
	position: fixed;
	inset-block-end: calc(var(--bottom-banners-end-height, 0px) + 0.75rem);
	inset-inline-end: 0.75rem;
	// Above card handles, within the board's stacking context so menus can cover it.
	z-index: 2;
	display: grid;
	place-items: center;
	inline-size: 44px;
	block-size: 44px;
	border: 1px solid var(--grey-200);
	border-radius: 0.75rem;
	background: var(--scheme-main);
	color: var(--text-strong);
	box-shadow: var(--shadow-sm);
	font-size: 1.125rem;

	&:focus-visible {
		outline: 2px solid var(--primary);
		outline-offset: 2px;
	}
}
</style>
