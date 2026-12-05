import {error} from '@/message'
import {useI18n} from 'vue-i18n'

export function useCopyToClipboard() {
	const {t} = useI18n({useScope: 'global'})

	function fallbackCopyTextToClipboard(text: string) {
		const focusedElement = document.activeElement
		// A native modal makes the rest of the document inert.
		const container = focusedElement?.closest('dialog:modal') ?? document.body
		const textArea = document.createElement('textarea')
		textArea.value = text

		// Avoid scrolling to bottom
		textArea.style.top = '0'
		textArea.style.left = '0'
		textArea.style.position = 'fixed'
	
		container.appendChild(textArea)
		try {
			textArea.focus()
			textArea.select()
			// NOTE: the execCommand is deprecated but as of 2022_09
			// widely supported and works without https
			if (!document.execCommand('copy')) {
				throw new Error('Copy command failed')
			}
		} finally {
			textArea.remove()
			if (focusedElement instanceof HTMLElement) {
				focusedElement.focus()
			}
		}
	}

	return async (text: string): Promise<boolean> => {
		try {
			if (navigator.clipboard) {
				await navigator.clipboard.writeText(text)
			} else {
				fallbackCopyTextToClipboard(text)
			}
			return true
		} catch {
			error(t('misc.copyError'))
			return false
		}
	}
}
