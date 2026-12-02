import type { Library } from './types';
import { normalizeLibrary, sameRecord } from './model';

export type SaveStatus = 'saved' | 'saving' | 'error' | 'conflict';
export type BrowserDraft = { id: string; state: Library; savedAt: number };
type Options = {
	getState: () => Library;
	onRevision: (revision: number) => void;
	onStatus: (status: SaveStatus, message: string) => void;
	onNotice: (message: string) => void;
	storageMode: 'local' | 'cloud';
};
const content = (value: Library) => ({
	papers: value.papers,
	concepts: value.concepts,
	attachments: value.attachments
});

/** Revision-checked server saves with independent, recoverable drafts per tab. */
export class NotebookClient {
	dirty = false;
	saving = false;
	conflict = false;
	private generation = 0;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private cacheTimer: ReturnType<typeof setTimeout> | undefined;
	private db: IDBDatabase | null = null;
	private readonly draftId = crypto.randomUUID();
	private cachedGeneration = -1;
	private retryCount = 0;
	private stopped = false;
	private pendingSave: { snapshot: Library; generation: number } | undefined;
	constructor(private options: Options) {}

	async open(): Promise<BrowserDraft[]> {
		this.db = await new Promise<IDBDatabase | null>((resolve) => {
			try {
				const request = indexedDB.open('labbook-site-drafts-v1', 1);
				request.onupgradeneeded = () =>
					request.result.createObjectStore('drafts', { keyPath: 'id' });
				request.onsuccess = () => resolve(request.result);
				request.onerror = request.onblocked = () => resolve(null);
			} catch {
				resolve(null);
			}
		});
		if (!this.db) {
			this.options.onNotice(
				'Browser recovery storage is unavailable. Server autosave is still active; export a backup before closing if a save fails.'
			);
			return [];
		}
		return new Promise((resolve) => {
			const request = this.db!.transaction('drafts').objectStore('drafts').getAll();
			request.onsuccess = () =>
				resolve(
					(request.result as BrowserDraft[]).filter(
						(draft) => !sameRecord(content(draft.state), content(this.options.getState()))
					)
				);
			request.onerror = () => resolve([]);
		});
	}

	private cache(snapshot: Library): Promise<void> {
		if (!this.db) return Promise.reject(new Error('Browser recovery storage is unavailable.'));
		const generation = this.generation;
		return new Promise((resolve, reject) => {
			const tx = this.db!.transaction('drafts', 'readwrite');
			tx.objectStore('drafts').put({
				id: this.draftId,
				state: snapshot,
				savedAt: Date.now()
			} satisfies BrowserDraft);
			tx.oncomplete = () => {
				this.cachedGeneration = generation;
				resolve();
			};
			tx.onerror = tx.onabort = () =>
				reject(
					new Error(
						'The browser recovery copy could not be saved. Export your notes if server saving fails.'
					)
				);
		});
	}

	async clearDraft(id: string): Promise<void> {
		if (!this.db) return;
		return new Promise((resolve, reject) => {
			const tx = this.db!.transaction('drafts', 'readwrite');
			tx.objectStore('drafts').delete(id);
			tx.oncomplete = () => resolve();
			tx.onerror = tx.onabort = () =>
				reject(new Error('The recovered browser copy is still available.'));
		});
	}

	changed(): void {
		if (this.stopped) return;
		this.dirty = true;
		this.generation++;
		this.options.onStatus(
			this.conflict ? 'conflict' : 'saving',
			this.conflict ? 'Save conflict · export your changes' : 'Saving…'
		);
		clearTimeout(this.cacheTimer);
		this.cacheTimer = setTimeout(
			() =>
				void this.cache(this.options.getState()).catch((error) =>
					this.options.onNotice(error.message)
				),
			150
		);
		clearTimeout(this.timer);
		this.timer = setTimeout(() => void this.flush(), 1200);
	}

	stop(): void {
		this.stopped = true;
		clearTimeout(this.timer);
		clearTimeout(this.cacheTimer);
	}

	async settle(): Promise<boolean> {
		while (this.saving) await new Promise<void>((resolve) => setTimeout(resolve, 30));
		return this.flush();
	}

	async flush(): Promise<boolean> {
		clearTimeout(this.timer);
		clearTimeout(this.cacheTimer);
		if (!this.dirty) return true;
		if (this.stopped) return false;
		if (this.saving || this.conflict) {
			// Closing, navigating, or saving again must retain the latest draft even
			// when an earlier request is in flight or revision checks block writes.
			await this.cache(this.options.getState()).catch((error) =>
				this.options.onNotice(error.message)
			);
			return false;
		}
		this.saving = true;
		// A failed response may already have committed. Keep its exact snapshot
		// until it is acknowledged, while caching newer keystrokes separately.
		const retrying = !!this.pendingSave;
		const batch = this.pendingSave ?? {
			generation: this.generation,
			snapshot: this.options.getState()
		};
		this.pendingSave = batch;
		const { generation, snapshot } = batch;
		let retry = false;
		try {
			await this.cache(this.options.getState()).catch(() => {});
			const response = await fetch('/api/library', {
				method: 'PUT',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(snapshot),
				signal: AbortSignal.timeout(25000)
			});
			const body: unknown = await response.json().catch(() => undefined);
			const result =
				body && typeof body === 'object' ? (body as { revision?: number; message?: string }) : {};
			let acknowledged =
				response.ok &&
				Number.isSafeInteger(result.revision) &&
				result.revision === snapshot.revision + 1;
			if (response.status === 409 && retrying) {
				const latest = await fetch('/api/library', {
					cache: 'no-store',
					signal: AbortSignal.timeout(25000)
				});
				const raw: unknown = await latest.json().catch(() => undefined);
				let saved: Library | undefined;
				try {
					saved = normalizeLibrary(raw).state;
				} catch {
					/* An invalid response cannot acknowledge a save. */
				}
				if (!latest.ok || !saved) {
					retry = true;
					throw new Error(
						'The connection was interrupted. Retrying automatically; keep this editor open.'
					);
				}
				if (saved.revision > snapshot.revision && sameRecord(content(saved), content(snapshot))) {
					acknowledged = true;
					result.revision = saved.revision;
				}
			}
			if (response.status === 409 && !acknowledged) {
				this.conflict = true;
				throw new Error(
					this.cachedGeneration === this.generation
						? 'A newer version was saved elsewhere. Your latest draft is preserved in this browser. Export your current notes, then reload to recover or merge them.'
						: 'A newer version was saved elsewhere. Export your current notes before closing or reloading; the latest browser recovery copy could not be confirmed.'
				);
			}
			if (!acknowledged) {
				retry = ![400, 401, 403, 413, 415, 422].includes(response.status);
				if (!retry) this.pendingSave = undefined;
				throw new Error(
					response.status === 401
						? 'Your sign-in expired. Sign in in another tab, then retry. Keep this editor open.'
						: typeof result.message === 'string'
							? result.message
							: 'The connection was interrupted. Retrying automatically; keep this editor open.'
				);
			}
			this.pendingSave = undefined;
			this.retryCount = 0;
			this.options.onRevision(result.revision!);
			if (this.generation === generation) {
				this.dirty = false;
				await this.clearDraft(this.draftId).catch(() => {});
				// If another keystroke arrived while clearing, its draft must be preserved.
				if (this.generation !== generation)
					await this.cache(this.options.getState()).catch(() => {});
				else {
					this.options.onStatus(
						'saved',
						this.options.storageMode === 'local' ? 'Saved on this device' : 'Saved to your library'
					);
					this.options.onNotice('');
				}
			}
			return !this.dirty;
		} catch (error) {
			// Fetch rejection/timeout has no response and must also be retried.
			if (
				error instanceof TypeError ||
				(error instanceof DOMException && ['AbortError', 'TimeoutError'].includes(error.name))
			)
				retry = true;
			this.options.onStatus(
				this.conflict ? 'conflict' : 'error',
				this.conflict
					? 'Save conflict · export your changes'
					: retry
						? 'Reconnecting · keep editor open'
						: 'Not saved · retry'
			);
			const message = retry
				? 'The connection was interrupted. Retrying automatically; keep this editor open.'
				: error instanceof Error
					? error.message
					: 'The save failed.';
			this.options.onNotice(
				this.cachedGeneration === this.generation
					? message
					: `${message} Browser recovery is unavailable for your latest changes. Export a backup before closing or reloading.`
			);
			return false;
		} finally {
			this.saving = false;
			if (
				this.dirty &&
				!this.conflict &&
				!this.stopped &&
				(retry || this.generation !== generation)
			)
				this.timer = setTimeout(
					() => void this.flush(),
					retry ? Math.min(30000, 2000 * 2 ** Math.min(this.retryCount++, 4)) : 1200
				);
		}
	}
}
