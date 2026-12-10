import {createAsyncComponent} from '@/helpers/createAsyncComponent'

export const loadEditor = () => import('@/components/input/editor/TipTap.vue')

const TipTap = createAsyncComponent(loadEditor)

export default TipTap
