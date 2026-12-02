import { openDatabase } from './board';
import { parsePublishedBoard, type PublishedBoard } from './published';

// A separate key leaves the original browser-only board available for recovery.
const draftKey = (id: string) => (id === 'default' ? 'website-draft' : `website-draft:${id}`);
export async function loadWebsiteDraft(id = 'default'): Promise<PublishedBoard | null> {
	const db = await openDatabase();
	try {
		const raw = await new Promise<unknown>((resolve, reject) => {
			const request = db.transaction('boards').objectStore('boards').get(draftKey(id));
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		return raw === undefined ? null : parsePublishedBoard(raw);
	} finally {
		db.close();
	}
}
export async function saveWebsiteDraft(value: PublishedBoard, id = 'default'): Promise<void> {
	const db = await openDatabase();
	try {
		await new Promise<void>((resolve, reject) => {
			const transaction = db.transaction('boards', 'readwrite');
			transaction.objectStore('boards').put(value, draftKey(id));
			transaction.oncomplete = () => resolve();
			transaction.onerror = () => reject(transaction.error);
			transaction.onabort = () => reject(transaction.error);
		});
	} finally {
		db.close();
	}
}
