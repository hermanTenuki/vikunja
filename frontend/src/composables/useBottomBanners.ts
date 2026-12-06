import {computed, shallowRef, toValue, type MaybeRefOrGetter} from 'vue'

export interface HorizontalRange {
	left: number
	right: number
}

interface BottomBanner extends HorizontalRange {
	offset: number
}

export const bottomBanners = shallowRef<BottomBanner[]>([])

/**
 * How far from the viewport bottom something spanning `range` must sit to clear
 * every banner below it. Banners elsewhere on the x-axis don't count.
 */
export function useBottomBannersOffset(range: MaybeRefOrGetter<HorizontalRange>) {
	return computed(() => {
		const {left, right} = toValue(range)
		const covering = bottomBanners.value.filter(banner => banner.left < right && banner.right > left)
		return Math.max(0, ...covering.map(banner => banner.offset))
	})
}
