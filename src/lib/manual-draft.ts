export interface LocalDraft<T> {
	base: T;
	state: T;
}

/** One current draft per tab/document. Opening a cloned tab forks its local draft. */
export class ManualDraft<T> {
	private db: IDBDatabase | undefined;
	private readonly id = crypto.randomUUID();
	private previous: string | null = null;
	private readonly key: string;
	constructor(scope: string) {
		this.key = `labbook-manual:${scope}`;
	}
	async open(): Promise<LocalDraft<T> | undefined> {
		try {
			this.previous = sessionStorage.getItem(this.key);
			this.db = await new Promise<IDBDatabase | undefined>((resolve) => {
				let settled = false;
				const finish = (db?: IDBDatabase) => {
					if (settled) {
						db?.close();
						return;
					}
					settled = true;
					clearTimeout(timer);
					resolve(db);
				};
				const timer = setTimeout(() => finish(), 1200);
				const request = indexedDB.open('labbook-manual-drafts-v1', 1);
				request.onupgradeneeded = () => request.result.createObjectStore('drafts');
				request.onsuccess = () => finish(request.result);
				request.onerror = request.onblocked = () => finish();
			});
			if (!this.db || !this.previous) return;
			return await new Promise((resolve) => {
				const request = this.db!.transaction('drafts').objectStore('drafts').get(this.previous!);
				request.onsuccess = () => resolve(request.result);
				request.onerror = () => resolve(undefined);
			});
		} catch {
			return;
		}
	}
	write(value: LocalDraft<T>): Promise<void> {
		if (!this.db) return Promise.resolve();
		return new Promise((resolve, reject) => {
			const tx = this.db!.transaction('drafts', 'readwrite');
			tx.objectStore('drafts').put(value, this.id);
			tx.oncomplete = () => {
				try {
					sessionStorage.setItem(this.key, this.id);
				} catch {
					/* Optional browser persistence. */
				}
				resolve();
			};
			tx.onerror = tx.onabort = () => reject(new Error('Local draft storage is unavailable.'));
		});
	}
	clear(): Promise<void> {
		if (!this.db) return Promise.resolve();
		return new Promise((resolve, reject) => {
			const tx = this.db!.transaction('drafts', 'readwrite');
			tx.objectStore('drafts').delete(this.id);
			tx.oncomplete = () => {
				try {
					const pointer = sessionStorage.getItem(this.key);
					if (pointer === this.id || pointer === this.previous) sessionStorage.removeItem(this.key);
				} catch {
					/* Optional browser persistence. */
				}
				resolve();
			};
			tx.onerror = tx.onabort = () => reject(new Error('Local draft storage is unavailable.'));
		});
	}
}
