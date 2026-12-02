import type { BlogDocument } from '../../blogs/model.ts';

export interface BlogDraftBase {
	title: string;
	category: string;
	content: string;
	pinned: boolean;
}

export interface BlogDraft extends BlogDraftBase {
	id: string;
	writerId?: string;
	base?: BlogDraftBase;
	baseUpdatedAt: string;
	updatedAt: string;
	/** Text survived an interrupted image backup. Never save it over the full post. */
	missingAttachmentIds?: string[];
}

interface StoredDraft extends BlogDraft {
	postId?: string;
}
interface EmergencyDraft extends BlogDraft {
	journalVersion: 1;
	attachmentIds: string[];
	baseAttachmentIds: string[];
}

const DATABASE_NAME = 'labbook-blog-drafts';
const JOURNAL_PREFIX = 'labbook-blog-draft:';
const STORAGE_TIMEOUT = 10_000;
let database: Promise<IDBDatabase> | undefined;
let connection: IDBDatabase | undefined;

function writerPrefix(id: string) {
	return `writer:${JSON.stringify(id)}:`;
}
/** An omitted writer identifies only the old version-1 backup. */
export function draftIdentity(id: string, writerId?: string) {
	return writerId === undefined ? id : `${writerPrefix(id)}${writerId}`;
}

function forgetConnection(db: IDBDatabase) {
	if (connection === db) {
		connection = undefined;
		database = undefined;
	}
}
function openDatabase(): Promise<IDBDatabase> {
	if (database) return database;
	const opened = new Promise<IDBDatabase>((resolve, reject) => {
		// Retain the version-1 store: an older open editor must not block backups
		// while waiting for a schema upgrade. Writer keys coexist with legacy IDs.
		const request = indexedDB.open(DATABASE_NAME);
		let expired = false;
		const timeout = setTimeout(() => {
			expired = true;
			database = undefined;
			reject(new Error('Browser draft storage is taking too long to open.'));
		}, STORAGE_TIMEOUT);
		request.onupgradeneeded = () => {
			if (!request.result.objectStoreNames.contains('drafts'))
				request.result.createObjectStore('drafts', { keyPath: 'id' });
		};
		request.onsuccess = () => {
			clearTimeout(timeout);
			const db = request.result;
			if (expired) {
				db.close();
				return;
			}
			connection = db;
			db.onversionchange = () => {
				forgetConnection(db);
				db.close();
			};
			db.onclose = () => forgetConnection(db);
			resolve(db);
		};
		request.onerror = () => {
			clearTimeout(timeout);
			if (!expired) database = undefined;
			reject(request.error || new Error('Browser draft storage could not be opened.'));
		};
	});
	database = opened;
	// A synchronous SecurityError from indexedDB.open must be retryable, too.
	void opened.catch(() => {
		if (database === opened) database = undefined;
	});
	return opened;
}

async function transaction<T>(
	mode: IDBTransactionMode,
	run: (store: IDBObjectStore) => () => T
): Promise<T> {
	let db = await openDatabase();
	let tx: IDBTransaction;
	try {
		tx = db.transaction('drafts', mode);
	} catch (reason) {
		if (!(reason instanceof DOMException) || reason.name !== 'InvalidStateError') throw reason;
		forgetConnection(db);
		db = await openDatabase();
		tx = db.transaction('drafts', mode);
	}
	return new Promise((resolve, reject) => {
		const timeout = setTimeout(() => {
			try {
				tx.abort();
			} catch {
				// A completed transaction may already have been removed by the browser.
			}
			reject(new Error('The browser draft could not be stored in time.'));
		}, STORAGE_TIMEOUT);
		let result: () => T;
		tx.oncomplete = () => {
			clearTimeout(timeout);
			try {
				resolve(result());
			} catch (reason) {
				reject(reason);
			}
		};
		tx.onerror = tx.onabort = () => {
			clearTimeout(timeout);
			reject(tx.error || new Error('The browser draft could not be stored.'));
		};
		try {
			result = run(tx.objectStore('drafts'));
		} catch (reason) {
			clearTimeout(timeout);
			tx.abort();
			reject(reason);
		}
	});
}

function isDraft(value: unknown): value is BlogDraft {
	if (!value || typeof value !== 'object') return false;
	const draft = value as BlogDraft;
	return (
		['id', 'title', 'category', 'content', 'baseUpdatedAt', 'updatedAt'].every(
			(key) => typeof draft[key as keyof BlogDraft] === 'string'
		) &&
		typeof draft.pinned === 'boolean' &&
		(draft.writerId === undefined || typeof draft.writerId === 'string') &&
		(draft.base === undefined ||
			(draft.base !== null &&
				typeof draft.base === 'object' &&
				['title', 'category', 'content'].every(
					(key) => typeof draft.base?.[key as keyof BlogDraftBase] === 'string'
				) &&
				typeof draft.base.pinned === 'boolean')) &&
		(draft.missingAttachmentIds === undefined ||
			(Array.isArray(draft.missingAttachmentIds) &&
				draft.missingAttachmentIds.every((key) => typeof key === 'string')))
	);
}
function envelope(content: string): Record<string, unknown> | undefined {
	try {
		const value = JSON.parse(content);
		if (value?.format === 'labbook-blog' && value.version === 1) return value;
	} catch {
		// Older drafts can contain plain Markdown.
	}
	return undefined;
}
function attachments(content?: string): Record<string, unknown> {
	const value = content === undefined ? undefined : envelope(content)?.attachments;
	return value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}
function textBackup(content: string) {
	const value = envelope(content);
	return value ? documentTextBackup(value) : { content, attachmentIds: [] };
}
function documentTextBackup(value: BlogDocument | Record<string, unknown>) {
	return {
		content: JSON.stringify({
			format: value.format,
			version: value.version,
			markdown: value.markdown,
			description: value.description,
			author: value.author,
			attachments: {}
		}),
		attachmentIds:
			value.attachments && typeof value.attachments === 'object'
				? Object.keys(value.attachments)
				: []
	};
}

/** Call before queuing IndexedDB work: unload cannot interrupt this small text journal. */
export function writeEmergencyDraft(
	draft: BlogDraft,
	documents?: { document: BlogDocument; baseDocument?: BlogDocument }
): boolean {
	// An incomplete recovery must never replace a backup that still has its images.
	if (draft.missingAttachmentIds?.length) return false;
	try {
		const text = documents ? documentTextBackup(documents.document) : textBackup(draft.content);
		const baseText = documents?.baseDocument
			? documentTextBackup(documents.baseDocument)
			: draft.base
				? textBackup(draft.base.content)
				: undefined;
		const journal: EmergencyDraft = {
			...draft,
			content: text.content,
			base: draft.base && baseText ? { ...draft.base, content: baseText.content } : undefined,
			journalVersion: 1,
			attachmentIds: text.attachmentIds,
			baseAttachmentIds: baseText?.attachmentIds || []
		};
		localStorage.setItem(
			`${JOURNAL_PREFIX}${draftIdentity(draft.id, draft.writerId)}`,
			JSON.stringify(journal)
		);
		return true;
	} catch {
		return false;
	}
}

function readEmergencyDrafts(id: string): EmergencyDraft[] {
	const drafts: EmergencyDraft[] = [];
	try {
		const keys = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index));
		for (const key of keys) {
			if (!key?.startsWith(JOURNAL_PREFIX)) continue;
			try {
				const value = JSON.parse(localStorage.getItem(key) || 'null');
				if (
					isDraft(value) &&
					value.id === id &&
					'journalVersion' in value &&
					value.journalVersion === 1 &&
					'attachmentIds' in value &&
					Array.isArray(value.attachmentIds) &&
					value.attachmentIds.every((key: unknown) => typeof key === 'string') &&
					'baseAttachmentIds' in value &&
					Array.isArray(value.baseAttachmentIds) &&
					value.baseAttachmentIds.every((key: unknown) => typeof key === 'string') &&
					key === `${JOURNAL_PREFIX}${draftIdentity(id, value.writerId)}`
				)
					drafts.push(value as EmergencyDraft);
			} catch {
				// One incomplete/corrupt record must not hide the other writers' drafts.
			}
		}
	} catch {
		// IndexedDB remains usable when localStorage is blocked.
	}
	return drafts;
}

function restoreEmergency(
	journal: EmergencyDraft,
	stored: BlogDraft | undefined,
	fallbackContent?: string
): BlogDraft {
	const missing = new Set<string>();
	function restore(content: string, ids: string[], sources: (string | undefined)[]) {
		const value = envelope(content);
		if (!value) return content;
		const available = Object.assign({}, ...sources.map(attachments));
		const recovered = Object.create(null) as Record<string, unknown>;
		for (const id of ids) {
			if (Object.hasOwn(available, id)) recovered[id] = available[id];
			else missing.add(id);
		}
		return JSON.stringify({ ...value, attachments: recovered });
	}
	const { journalVersion, attachmentIds, baseAttachmentIds, ...draft } = journal;
	void journalVersion;
	draft.content = restore(journal.content, attachmentIds, [
		fallbackContent,
		stored?.base?.content,
		stored?.content
	]);
	if (journal.base) {
		draft.base = {
			...journal.base,
			content: restore(journal.base.content, baseAttachmentIds, [
				fallbackContent,
				stored?.content,
				stored?.base?.content
			])
		};
	}
	if (missing.size) draft.missingAttachmentIds = [...missing];
	else delete draft.missingAttachmentIds;
	return draft;
}

/** Return each writer's newest recoverable draft, including the old shared backup. */
export async function readDrafts(id: string, fallbackContent?: string): Promise<BlogDraft[]> {
	const journals = readEmergencyDrafts(id);
	let stored: BlogDraft[];
	try {
		stored = await transaction('readonly', (store) => {
			const legacy = store.get(id);
			const prefix = writerPrefix(id);
			const writers = store.getAll(IDBKeyRange.bound(prefix, `${prefix}\uffff`));
			return () =>
				[legacy.result, ...writers.result]
					.filter((value): value is StoredDraft => isDraft(value))
					.map(({ postId, ...draft }) => ({ ...draft, id: postId ?? draft.id }))
					.filter((draft) => draft.id === id);
		});
	} catch (reason) {
		if (!journals.length) throw reason;
		stored = [];
	}
	const result = new Map(stored.map((draft) => [draftIdentity(id, draft.writerId), draft]));
	for (const journal of journals) {
		const key = draftIdentity(id, journal.writerId);
		const existing = result.get(key);
		if (!existing || journal.updatedAt >= existing.updatedAt)
			result.set(key, restoreEmergency(journal, existing, fallbackContent));
	}
	return [...result.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** Compatibility for callers that only display one recovery candidate. */
export const readDraft = async (id: string) => (await readDrafts(id))[0];

export async function writeDraft(draft: BlogDraft): Promise<void> {
	if (draft.missingAttachmentIds?.length)
		throw new Error('This recovered draft is missing images; its full backup has been preserved.');
	await transaction('readwrite', (store) => {
		store.put({
			...draft,
			id: draftIdentity(draft.id, draft.writerId),
			...(draft.writerId === undefined ? {} : { postId: draft.id })
		} satisfies StoredDraft);
		return () => undefined;
	});
}

/** Never delete another tab's recovery data. No writer means the legacy record only. */
export async function deleteDraft(id: string, writerId?: string): Promise<void> {
	const key = draftIdentity(id, writerId);
	const journalKey = `${JOURNAL_PREFIX}${key}`;
	let previousJournal: string | null | undefined;
	try {
		previousJournal = localStorage.getItem(journalKey);
	} catch {
		// The database backup can still be cleared when localStorage is blocked.
	}
	await transaction('readwrite', (store) => {
		store.delete(key);
		return () => undefined;
	});
	try {
		// An edit made during the asynchronous deletion has a newer journal.
		if (localStorage.getItem(journalKey) === previousJournal) localStorage.removeItem(journalKey);
	} catch {
		// A stale journal is safer than deleting a different writer's backup.
	}
}
