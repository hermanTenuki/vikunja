import {inject, provide, shallowRef, type InjectionKey, type ShallowRef} from 'vue'

const targetKey: InjectionKey<ShallowRef<HTMLElement | null>> = Symbol()

export function provideProjectViewActionsTarget() {
	provide(targetKey, shallowRef(null))
}

export function useProjectViewActionsTarget() {
	return inject(targetKey, () => shallowRef<HTMLElement | null>(null), true)
}
