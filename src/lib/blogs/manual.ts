import {
	changesBetween,
	hasChanges,
	applyChanges,
	type BlogSnapshot,
	type BlogSaveAck
} from './sync-model.ts';
import { mergeBlogSnapshots } from './merge.ts';
import { validateBlogDocument } from './model.ts';

export const sameBlog = (a: BlogSnapshot, b: BlogSnapshot) => !hasChanges(changesBetween(a, b));
export function validateSnapshot(value: unknown): BlogSnapshot {
	if (!value || typeof value !== 'object') throw new Error('Invalid post.');
	const note = value as BlogSnapshot;
	if (
		typeof note.id !== 'string' ||
		typeof note.title !== 'string' ||
		typeof note.category !== 'string' ||
		typeof note.pinned !== 'boolean' ||
		typeof note.updated_at !== 'string'
	)
		throw new Error('Invalid post.');
	return { ...note, document: validateBlogDocument(note.document) };
}
export function mergeManualBlog(
	base: BlogSnapshot,
	local: BlogSnapshot,
	remote: BlogSnapshot
): BlogSnapshot {
	const result = mergeBlogSnapshots(base, local, remote, { prefer: 'local' });
	if (!result.snapshot) throw new Error('The post could not be prepared for saving.');
	return result.snapshot;
}
const failure = (status: number) =>
	new Error(
		status === 401
			? 'Sign in again, then click Save. Your edits are still in this browser.'
			: 'Not saved. Your edits are still in this browser. Click Save to try again.'
	);

/** One explicit save, with bounded revision rebasing and no background retries. */
export async function saveManualBlog(
	base: BlogSnapshot,
	desired: BlogSnapshot,
	request: typeof fetch = fetch
): Promise<BlogSnapshot> {
	let latest = base;
	const url = `/api/notes/${encodeURIComponent(base.id)}`;
	try {
		for (let attempt = 0; attempt < 3; attempt++) {
			const next = mergeManualBlog(base, desired, latest);
			const changes = changesBetween(latest, next);
			if (!hasChanges(changes)) return latest;
			const response = await request(url, {
				method: 'PATCH',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ protocol: 2, expected_updated_at: latest.updated_at, changes }),
				signal: AbortSignal.timeout(25000)
			});
			const ack = (await response.json().catch(() => undefined)) as BlogSaveAck | undefined;
			if (response.ok && ack?.id === base.id && typeof ack.updated_at === 'string' && !ack.refresh)
				return { ...applyChanges(latest, changes), updated_at: ack.updated_at };
			if (response.status !== 409 && !(response.ok && ack?.refresh)) throw failure(response.status);
			const read = await request(url, { cache: 'no-store', signal: AbortSignal.timeout(25000) });
			if (!read.ok) throw failure(read.status);
			latest = validateSnapshot(await read.json());
			if (latest.id !== base.id) throw failure(503);
		}
	} catch (error) {
		if (error instanceof Error && /Sign in again/.test(error.message)) throw error;
		throw failure(503);
	}
	throw failure(409);
}
