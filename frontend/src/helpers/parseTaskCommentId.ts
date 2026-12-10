export function parseTaskCommentId(hash: string): number | null {
	const match = /^#comment-([1-9][0-9]*)$/.exec(hash)
	if (match?.[0] !== hash) {
		return null
	}
	const id = Number(match[1])
	return Number.isSafeInteger(id) ? id : null
}
