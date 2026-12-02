/** Preserve a textarea selection across an incoming replacement, including edits before the caret. */
export function mapSelection(before: string, after: string, start: number, end: number) {
	let prefix = 0;
	while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix])
		prefix++;
	let suffix = 0;
	while (
		suffix < before.length - prefix &&
		suffix < after.length - prefix &&
		before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
	)
		suffix++;
	const map = (at: number) =>
		at <= prefix
			? at
			: at >= before.length - suffix
				? at + after.length - before.length
				: Math.min(after.length - suffix, prefix + at - prefix);
	return { start: map(start), end: map(end) };
}
