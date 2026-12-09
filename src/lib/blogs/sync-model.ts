import type { Note } from '../types/quiz.ts';
import type { Attachment } from '../labbook/types.ts';
import { parseBlogContent, validateBlogDocument, type BlogDocument } from './model.ts';

/** A complete, revisioned editor state. Revisions are opaque database timestamps. */
export interface BlogSnapshot {
	id: string;
	title: string;
	category: string;
	pinned: boolean;
	updated_at: string;
	document: BlogDocument;
}

export interface BlogChanges {
	title?: string;
	category?: string;
	pinned?: boolean;
	markdown?: string;
	description?: string;
	author?: string;
	/** New, immutable attachments only. Existing image bytes never need retransmission. */
	attachments?: Record<string, Attachment>;
}

export interface BlogSaveRequest {
	protocol: 2;
	expected_updated_at: string;
	changes: BlogChanges;
}

export interface BlogSaveAck {
	id: string;
	updated_at: string;
	/** A retry was already applied; fetch the current snapshot before adopting its revision. */
	refresh?: true;
}

/** A conditional read may reuse the exact attachment map whose digest was sent. */
export interface BlogReadSnapshot extends BlogSnapshot {
	attachments_unchanged?: true;
}

const attachmentDigests = new WeakMap<Record<string, Attachment>, Promise<string>>();

/** Include image names and MIME types so older clients replacing an ID remain safe. */
export function attachmentDigest(attachments: Record<string, Attachment>): Promise<string> {
	let digest = attachmentDigests.get(attachments);
	if (!digest) {
		digest = crypto.subtle
			.digest('SHA-256', new TextEncoder().encode(JSON.stringify(attachments)))
			.then((bytes) =>
				Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('')
			);
		attachmentDigests.set(attachments, digest);
		void digest.catch(() => attachmentDigests.delete(attachments));
	}
	return digest;
}

const metadata = ['title', 'category', 'pinned'] as const;
const textFields = ['markdown', 'description', 'author'] as const;
const allowed = new Set<string>([...metadata, ...textFields, 'attachments']);
const own = (value: object, key: string) => Object.hasOwn(value, key);

function label(field: 'title' | 'category', value: string): string {
	return value.trim() || (field === 'title' ? 'Untitled post' : 'General');
}

export function attachmentEqual(left: Attachment, right: Attachment): boolean {
	return (
		left.name === right.name &&
		left.mime === right.mime &&
		left.data === right.data &&
		left.url === right.url
	);
}

export function snapshotFromNote(note: Note): BlogSnapshot {
	return {
		id: note.id,
		title: note.title,
		category: note.category,
		pinned: note.pinned,
		updated_at: note.updated_at,
		document: parseBlogContent(note.content)
	};
}

/** Validate the untrusted delta before applying it to a stored document. */
export function validateChanges(value: unknown): BlogChanges {
	if (!value || typeof value !== 'object' || Array.isArray(value))
		throw new Error('Invalid blog changes.');
	const raw = value as Record<string, unknown>;
	if (Object.keys(raw).some((key) => !allowed.has(key))) throw new Error('Unknown blog change.');
	const changes: BlogChanges = {};
	for (const field of ['title', 'category'] as const) {
		if (!own(raw, field)) continue;
		if (typeof raw[field] !== 'string' || raw[field].length > (field === 'title' ? 1000 : 100))
			throw new Error(`Invalid ${field}.`);
		changes[field] = label(field, raw[field]);
	}
	if (own(raw, 'pinned')) {
		if (typeof raw.pinned !== 'boolean') throw new Error('Invalid pinned value.');
		changes.pinned = raw.pinned;
	}
	for (const [field, limit] of [
		['markdown', 2_000_000],
		['description', 1000],
		['author', 200]
	] as const) {
		if (!own(raw, field)) continue;
		if (typeof raw[field] !== 'string' || raw[field].length > limit)
			throw new Error(`Blog ${field} is invalid or too long.`);
		changes[field] = raw[field];
	}
	if (own(raw, 'attachments')) {
		changes.attachments = validateBlogDocument({
			format: 'labbook-blog',
			version: 1,
			markdown: '',
			description: '',
			author: '',
			attachments: raw.attachments
		}).attachments;
	}
	return changes;
}

export function hasChanges(changes: BlogChanges): boolean {
	return (
		[...metadata, ...textFields].some((field) => changes[field] !== undefined) ||
		Object.keys(changes.attachments ?? {}).length > 0
	);
}

/** Compute a compact delta without serializing or copying unchanged embedded image data. */
export function changesBetween(base: BlogSnapshot, current: BlogSnapshot): BlogChanges {
	if (base.id !== current.id) throw new Error('Cannot compare different posts.');
	const changes: BlogChanges = {};
	for (const field of ['title', 'category'] as const) {
		const value = label(field, current[field]);
		if (value !== base[field]) changes[field] = value;
	}
	if (current.pinned !== base.pinned) changes.pinned = current.pinned;
	for (const field of textFields) {
		if (current.document[field] !== base.document[field]) changes[field] = current.document[field];
	}
	const additions: [string, Attachment][] = [];
	for (const [id, attachment] of Object.entries(current.document.attachments)) {
		if (!own(base.document.attachments, id)) additions.push([id, attachment]);
		else if (!attachmentEqual(base.document.attachments[id], attachment))
			throw new Error('An existing attachment cannot be replaced. Add it as a new image.');
	}
	if (additions.length) changes.attachments = Object.fromEntries(additions);
	return changes;
}

/** Apply a validated delta without mutating the base or discarding another tab's images. */
export function applyChanges(base: BlogSnapshot, changes: BlogChanges): BlogSnapshot {
	const document = { ...base.document };
	for (const field of textFields) {
		if (changes[field] !== undefined) document[field] = changes[field];
	}
	if (changes.attachments) {
		const attachments = { ...document.attachments };
		for (const [id, attachment] of Object.entries(changes.attachments)) {
			if (own(attachments, id) && !attachmentEqual(attachments[id], attachment))
				throw new Error('An existing attachment cannot be replaced. Add it as a new image.');
		}
		document.attachments = { ...attachments, ...changes.attachments };
	}
	return {
		...base,
		title: changes.title === undefined ? base.title : label('title', changes.title),
		category: changes.category === undefined ? base.category : label('category', changes.category),
		pinned: changes.pinned ?? base.pinned,
		document
	};
}

/** Idempotent retries only succeed when every requested value is already present. */
export function changesAreApplied(current: BlogSnapshot, changes: BlogChanges): boolean {
	for (const field of metadata) {
		if (changes[field] !== undefined && current[field] !== changes[field]) return false;
	}
	for (const field of textFields) {
		if (changes[field] !== undefined && current.document[field] !== changes[field]) return false;
	}
	for (const [id, attachment] of Object.entries(changes.attachments ?? {})) {
		if (
			!own(current.document.attachments, id) ||
			!attachmentEqual(current.document.attachments[id], attachment)
		)
			return false;
	}
	return true;
}
