import type { Attachment } from '../labbook/types.ts';
import type { BlogSnapshot } from './sync-model.ts';

interface Range {
	start: number;
	end: number;
	nextStart: number;
	nextEnd: number;
}

interface Change {
	start: number;
	end: number;
	text: string;
}

interface Budget {
	remaining: number;
}

/** A bounded Myers diff. Exhaustion falls back to a larger, conservative edit. */
function diff(a: readonly string[], b: readonly string[], budget: Budget): Range[] | null {
	let prefix = 0;
	while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
	let aEnd = a.length;
	let bEnd = b.length;
	while (aEnd > prefix && bEnd > prefix && a[aEnd - 1] === b[bEnd - 1]) {
		aEnd--;
		bEnd--;
	}
	const n = aEnd - prefix;
	const m = bEnd - prefix;
	if (!n && !m) return [];
	if (!n || !m) return [{ start: prefix, end: aEnd, nextStart: prefix, nextEnd: bEnd }];
	const frontier = new Map<number, number>([[1, 0]]);
	const trace: Map<number, number>[] = [];
	for (let distance = 0; distance <= Math.min(n + m, 128); distance++) {
		trace.push(new Map(frontier));
		for (let diagonal = -distance; diagonal <= distance; diagonal += 2) {
			if (--budget.remaining < 0) return null;
			let x =
				diagonal === -distance ||
				(diagonal !== distance &&
					(frontier.get(diagonal - 1) ?? -1) < (frontier.get(diagonal + 1) ?? -1))
					? (frontier.get(diagonal + 1) ?? 0)
					: (frontier.get(diagonal - 1) ?? 0) + 1;
			let y = x - diagonal;
			while (x < n && y < m && a[prefix + x] === b[prefix + y]) {
				if (--budget.remaining < 0) return null;
				x++;
				y++;
			}
			frontier.set(diagonal, x);
			if (x < n || y < m) continue;
			const reversed: Range[] = [];
			for (let d = distance; d > 0; d--) {
				const previous = trace[d];
				const k = x - y;
				const insertion =
					k === -d || (k !== d && (previous.get(k - 1) ?? -1) < (previous.get(k + 1) ?? -1));
				const previousX = previous.get(k + (insertion ? 1 : -1)) ?? 0;
				const previousY = previousX - (k + (insertion ? 1 : -1));
				reversed.push({
					start: prefix + previousX,
					end: prefix + previousX + (insertion ? 0 : 1),
					nextStart: prefix + previousY,
					nextEnd: prefix + previousY + (insertion ? 1 : 0)
				});
				x = previousX;
				y = previousY;
			}
			const ranges: Range[] = [];
			for (const range of reversed.reverse()) {
				const last = ranges.at(-1);
				if (last && last.end === range.start && last.nextEnd === range.nextStart) {
					last.end = range.end;
					last.nextEnd = range.nextEnd;
				} else ranges.push(range);
			}
			return ranges;
		}
	}
	return null;
}

function offsets(parts: readonly string[]): number[] {
	const result = [0];
	for (const part of parts) result.push(result[result.length - 1] + part.length);
	return result;
}

function replacement(base: string, next: string, offset: number): Change[] {
	let start = 0;
	while (start < base.length && start < next.length && base[start] === next[start]) start++;
	let end = base.length;
	let nextEnd = next.length;
	while (end > start && nextEnd > start && base[end - 1] === next[nextEnd - 1]) {
		end--;
		nextEnd--;
	}
	// Keep UTF-16 surrogate pairs intact when trimming a large changed paragraph.
	const splitsPair = (text: string, position: number) =>
		position > 0 &&
		position < text.length &&
		/[\uD800-\uDBFF]/.test(text[position - 1]) &&
		/[\uDC00-\uDFFF]/.test(text[position]);
	if (splitsPair(base, start) || splitsPair(next, start)) start--;
	if (splitsPair(base, end) || splitsPair(next, nextEnd)) {
		end++;
		nextEnd++;
	}
	return start === end && start === nextEnd
		? []
		: [{ start: offset + start, end: offset + end, text: next.slice(start, nextEnd) }];
}

function refine(base: string, next: string, offset: number, budget: Budget): Change[] {
	const trimmed = replacement(base, next, offset);
	if (!trimmed.length) return [];
	const coarse = trimmed[0];
	const removed = base.slice(coarse.start - offset, coarse.end - offset);
	// Avoid allocating millions of character tokens for an entire rewritten document.
	if (removed.length + coarse.text.length > 65_536 || budget.remaining < 0) return trimmed;
	const a = Array.from(removed);
	const b = Array.from(coarse.text);
	const ranges = diff(a, b, budget);
	if (!ranges) return trimmed;
	const aOffsets = offsets(a);
	const bOffsets = offsets(b);
	return ranges.map((range) => ({
		start: coarse.start + aOffsets[range.start],
		end: coarse.start + aOffsets[range.end],
		text: coarse.text.slice(bOffsets[range.nextStart], bOffsets[range.nextEnd])
	}));
}

function changes(base: string, next: string, budget: Budget): Change[] {
	if (base === next) return [];
	const a = base.match(/[^\n]*\n|[^\n]+$/g) ?? [];
	const b = next.match(/[^\n]*\n|[^\n]+$/g) ?? [];
	const ranges = diff(a, b, budget);
	if (!ranges) return refine(base, next, 0, budget);
	const aOffsets = offsets(a);
	const bOffsets = offsets(b);
	return ranges.flatMap((range) =>
		refine(
			base.slice(aOffsets[range.start], aOffsets[range.end]),
			next.slice(bOffsets[range.nextStart], bOffsets[range.nextEnd]),
			aOffsets[range.start],
			budget
		)
	);
}

function overlaps(a: Change, b: Change): boolean {
	if (a.start === a.end && b.start === b.end) return a.start === b.start;
	// Inserting at the edge of a deletion is ambiguous: a deleted paragraph's
	// new prefix must not silently become the next paragraph's prefix.
	if (a.start === a.end) return a.start >= b.start && a.start <= b.end;
	if (b.start === b.end) return b.start >= a.start && b.start <= a.end;
	return a.start < b.end && b.start < a.end;
}

function imageCounts(markdown: string): Map<string, number> {
	const counts = new Map<string, number>();
	for (const match of markdown.matchAll(/!\[[^\]\n]*\]\((?:<([^>\n]+)>|([^\s)]+))/g)) {
		const source = match[1] ?? match[2];
		counts.set(source, (counts.get(source) ?? 0) + 1);
	}
	return counts;
}

interface TextMerge {
	text: string | null;
	conflict: boolean;
}

export interface BlogMergeOptions {
	/** Only set after the user explicitly chooses how to resolve overlapping edits. */
	prefer?: 'local' | 'remote';
}

/** Never inserts conflict markers into the user's post. */
function mergeText(
	base: string,
	local: string,
	remote: string,
	prefer?: BlogMergeOptions['prefer']
): TextMerge {
	if (local === remote || remote === base) return { text: local, conflict: false };
	if (local === base) return { text: remote, conflict: false };
	const budget = { remaining: 2_000_000 };
	const left = changes(base, prefer === 'remote' ? remote : local, budget);
	const right = changes(base, prefer === 'remote' ? local : remote, budget);
	const combined = [...left];
	let conflict = false;
	let leftIndex = 0;
	for (const change of right) {
		// Both edit lists are ordered and internally disjoint. Scan only touching
		// ranges, rather than comparing every hunk with every other hunk.
		while (leftIndex < left.length && left[leftIndex].end < change.start) leftIndex++;
		let identical = false;
		let overlapping = false;
		for (let index = leftIndex; index < left.length && left[index].start <= change.end; index++) {
			const other = left[index];
			identical ||=
				other.start === change.start && other.end === change.end && other.text === change.text;
			overlapping ||= overlaps(other, change);
		}
		if (identical) continue;
		if (overlapping) {
			if (!prefer) return { text: null, conflict: true };
			conflict = true;
			continue;
		}
		combined.push(change);
	}
	combined.sort((a, b) => a.start - b.start || a.end - b.end);
	const parts: string[] = [];
	let cursor = 0;
	for (const change of combined) {
		parts.push(base.slice(cursor, change.start), change.text);
		cursor = change.end;
	}
	parts.push(base.slice(cursor));
	const merged = parts.join('');
	// Two concurrent moves of the same drawing can share a deletion but insert it
	// in different places. A text-only diff would silently duplicate that drawing.
	const localImages = imageCounts(local);
	const remoteImages = imageCounts(remote);
	const mergedImages = imageCounts(merged);
	for (const source of imageCounts(base).keys()) {
		const count = mergedImages.get(source) ?? 0;
		if (
			count < Math.min(localImages.get(source) ?? 0, remoteImages.get(source) ?? 0) ||
			count > Math.max(localImages.get(source) ?? 0, remoteImages.get(source) ?? 0)
		)
			return { text: prefer ? (prefer === 'local' ? local : remote) : null, conflict: true };
	}
	if (merged.length > 2_000_000)
		return { text: prefer ? (prefer === 'local' ? local : remote) : null, conflict: true };
	return { text: merged, conflict };
}

function sameAttachment(a: Attachment, b: Attachment): boolean {
	return a.name === b.name && a.mime === b.mime && a.data === b.data && a.url === b.url;
}

export interface BlogMergeResult {
	snapshot: BlogSnapshot | null;
	conflicts: string[];
}

/** Merge independent edits against a common saved revision, without mutating inputs. */
export function mergeBlogSnapshots(
	base: BlogSnapshot,
	local: BlogSnapshot,
	remote: BlogSnapshot,
	options: BlogMergeOptions = {}
): BlogMergeResult {
	const conflicts: string[] = [];
	if (base.id !== local.id || base.id !== remote.id) return { snapshot: null, conflicts: ['id'] };
	function field<T>(name: string, before: T, ours: T, theirs: T): T {
		if (ours === theirs || theirs === before) return ours;
		if (ours === before) return theirs;
		conflicts.push(name);
		return options.prefer === 'remote' ? theirs : ours;
	}
	const markdown = mergeText(
		base.document.markdown,
		local.document.markdown,
		remote.document.markdown,
		options.prefer
	);
	if (markdown.conflict) conflicts.push('markdown');
	const attachments: Record<string, Attachment> = {};
	// Attachments are immutable blobs: retain their IDs even after a Markdown image
	// is removed, so an older tab, undo, or a recovered draft can still reference it.
	for (const snapshot of [base, local, remote]) {
		for (const [id, attachment] of Object.entries(snapshot.document.attachments)) {
			if (Object.hasOwn(attachments, id) && !sameAttachment(attachments[id], attachment)) {
				if (!conflicts.includes(`attachments.${id}`)) conflicts.push(`attachments.${id}`);
			} else {
				Object.defineProperty(attachments, id, {
					value: { ...attachment },
					enumerable: true,
					configurable: true,
					writable: true
				});
			}
		}
	}
	if (options.prefer) {
		const preferred = (options.prefer === 'local' ? local : remote).document.attachments;
		for (const [id, attachment] of Object.entries(preferred)) {
			if (conflicts.includes(`attachments.${id}`)) attachments[id] = { ...attachment };
		}
	}
	const snapshot: BlogSnapshot = {
		...remote,
		title: field('title', base.title, local.title, remote.title),
		category: field('category', base.category, local.category, remote.category),
		pinned: field('pinned', base.pinned, local.pinned, remote.pinned),
		document: {
			format: field('format', base.document.format, local.document.format, remote.document.format),
			version: field(
				'version',
				base.document.version,
				local.document.version,
				remote.document.version
			),
			markdown: markdown.text ?? local.document.markdown,
			description: field(
				'description',
				base.document.description,
				local.document.description,
				remote.document.description
			),
			author: field('author', base.document.author, local.document.author, remote.document.author),
			attachments
		}
	};
	return { snapshot: conflicts.length && !options.prefer ? null : snapshot, conflicts };
}
