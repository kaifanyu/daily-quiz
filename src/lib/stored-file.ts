/**
 * Images and PDFs live in the public `labbook-files` Supabase Storage bucket. Notes,
 * posts and boards keep only the file's public URL, so loading text never downloads
 * file bytes. Older records still embed base64 `data:` URLs and remain readable.
 */
export const FILE_BUCKET = 'labbook-files';
export const MAX_STORED_FILE_BYTES = 20 * 1024 * 1024;
export const STORED_FILE_TYPES = {
	'image/png': 'png',
	'image/jpeg': 'jpg',
	'image/webp': 'webp',
	'image/gif': 'gif',
	'application/pdf': 'pdf'
} as const;
export type StoredFileType = keyof typeof STORED_FILE_TYPES;

/** Strict enough to be safe inside src/href attributes: HTTPS, no query, quotes or spaces. */
const STORED_FILE_URL = /^https:\/\/[A-Za-z0-9.-]{1,253}(?::\d{1,5})?\/[A-Za-z0-9._~/%-]{1,1000}$/;

export function isStoredFileUrl(value: unknown): value is string {
	return typeof value === 'string' && STORED_FILE_URL.test(value);
}

export function storedFilePath(sha256: string, mime: StoredFileType): string {
	return `${sha256}.${STORED_FILE_TYPES[mime]}`;
}

async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', bytes);
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Uploads a file once (content-addressed, so repeats are free) and returns its public URL.
 * Returns null when the server keeps files embedded instead (local development notebooks).
 */
export async function uploadStoredFile(blob: Blob, mime: StoredFileType): Promise<string | null> {
	if (blob.size > MAX_STORED_FILE_BYTES) throw new Error('Files must be at most 20 MB.');
	const bytes = await blob.arrayBuffer();
	const sha256 = await sha256Hex(bytes);
	let response: Response;
	try {
		response = await fetch(`/api/files?sha256=${sha256}`, {
			method: 'POST',
			headers: { 'content-type': mime },
			body: bytes,
			signal: AbortSignal.timeout(60_000)
		});
	} catch {
		throw new Error('The file could not be uploaded. Check your connection and try again.');
	}
	const result = (await response.json().catch(() => null)) as {
		url?: unknown;
		embed?: unknown;
		message?: unknown;
	} | null;
	if (response.ok && result?.embed === true) return null;
	if (response.ok && isStoredFileUrl(result?.url)) return result.url;
	throw new Error(
		response.status === 401
			? 'Sign in again before adding files.'
			: typeof result?.message === 'string'
				? result.message
				: 'The file could not be uploaded. Please try again.'
	);
}

/** Converts an embedded `data:` URL into a stored file URL, or returns it unchanged locally. */
export async function storeDataUrl(data: string): Promise<string> {
	const mime = /^data:([^;,]+);base64,/.exec(data)?.[1];
	if (!mime || !(mime in STORED_FILE_TYPES)) throw new Error('This file type cannot be stored.');
	const blob = await (await fetch(data)).blob();
	return (await uploadStoredFile(blob, mime as StoredFileType)) ?? data;
}
