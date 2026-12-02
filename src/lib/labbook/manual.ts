import { normalizeLibrary, sameRecord, allEntries, attachmentIds } from './model.ts';
import type { Library, LibraryEntry } from './types.ts';

export const sameLibrary = (a: Library, b: Library) =>
	sameRecord({ ...a, revision: 0 }, { ...b, revision: 0 });

function mergeEntry(base: LibraryEntry, local: LibraryEntry, remote: LibraryEntry): LibraryEntry {
	const merged = { ...remote };
	for (const key of Object.keys(local) as (keyof LibraryEntry)[]) {
		if (key === 'notes') continue;
		if (!sameRecord(local[key], base[key])) Object.assign(merged, { [key]: local[key] });
	}
	if (!Object.hasOwn(local, 'pdfId') && Object.hasOwn(base, 'pdfId')) delete merged.pdfId;
	const notes = { ...remote.notes };
	for (const key of Object.keys(local.notes) as (keyof typeof notes)[]) {
		if (local.notes[key] !== base.notes[key]) notes[key] = local.notes[key];
	}
	return { ...merged, notes };
}

/** An explicit Save applies the fields edited here and retains unrelated edits from other tabs. */
export function mergeManualLibrary(base: Library, local: Library, remote: Library): Library {
	const mergeGroup = <T extends LibraryEntry>(before: T[], mine: T[], latest: T[]): T[] => {
		const b = new Map(before.map((item) => [item.id, item]));
		const l = new Map(mine.map((item) => [item.id, item]));
		const r = new Map(latest.map((item) => [item.id, item]));
		const result: T[] = [];
		for (const id of new Set([...r.keys(), ...l.keys()])) {
			const prior = b.get(id),
				desired = l.get(id),
				saved = r.get(id);
			if (prior && !desired) continue;
			if (desired && prior && saved) result.push(mergeEntry(prior, desired, saved) as T);
			else if (desired && (!prior || !sameRecord(prior, desired))) result.push(desired);
			else if (saved) result.push(saved);
		}
		return result;
	};
	const result: Library = {
		...remote,
		papers: mergeGroup(base.papers, local.papers, remote.papers),
		concepts: mergeGroup(base.concepts, local.concepts, remote.concepts),
		attachments: { ...remote.attachments }
	};
	const used = attachmentIds(allEntries(result));
	for (const [id, attachment] of Object.entries(local.attachments)) {
		if (
			!Object.hasOwn(base.attachments, id) ||
			!sameRecord(base.attachments[id], attachment) ||
			(used.has(id) && !Object.hasOwn(result.attachments, id))
		) {
			Object.defineProperty(result.attachments, id, {
				value: attachment,
				enumerable: true,
				configurable: true,
				writable: true
			});
		}
	}
	for (const id of Object.keys(base.attachments)) {
		if (!Object.hasOwn(local.attachments, id) && !used.has(id)) delete result.attachments[id];
	}
	return normalizeLibrary(result).state;
}

const failure = (status: number) =>
	new Error(
		status === 401
			? 'Sign in again, then click Save. Your edits are still in this browser.'
			: 'Not saved. Your edits are still in this browser. Click Save to try again.'
	);

export async function saveManualLibrary(
	base: Library,
	desired: Library,
	request: typeof fetch = fetch
): Promise<Library> {
	let next = { ...desired, revision: base.revision };
	try {
		for (let attempt = 0; attempt < 3; attempt++) {
			const response = await request('/api/library', {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(next),
				signal: AbortSignal.timeout(25000)
			});
			const result = (await response.json().catch(() => undefined)) as
				| { revision?: number }
				| undefined;
			if (response.ok && result?.revision === next.revision + 1)
				return { ...next, revision: result.revision };
			if (response.status !== 409) throw failure(response.status);
			const read = await request('/api/library', {
				cache: 'no-store',
				signal: AbortSignal.timeout(25000)
			});
			if (!read.ok) throw failure(read.status);
			const latest = normalizeLibrary(await read.json()).state;
			next = mergeManualLibrary(base, desired, latest);
			if (sameLibrary(next, latest)) return latest; // A prior Save committed but its response was lost.
		}
	} catch (error) {
		if (error instanceof Error && /Sign in again/.test(error.message)) throw error;
		throw failure(503);
	}
	throw failure(409);
}
