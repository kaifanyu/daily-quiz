import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getNotebookAccess, isLocalNotebook } from '$lib/server/labbook/auth';
import { getDb } from '$lib/server/services';
import {
	FILE_BUCKET,
	MAX_STORED_FILE_BYTES,
	STORED_FILE_TYPES,
	storedFilePath,
	type StoredFileType
} from '$lib/stored-file';

const headers = { 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' };

/**
 * Owner-only upload of one image or PDF to public storage. Files are named by the SHA-256
 * the browser computed, so re-uploading identical bytes is harmless and URLs never change.
 */
export const POST: RequestHandler = async (event) => {
	if (!(await getNotebookAccess(event)).canEdit)
		return json({ message: 'Sign in before adding files.' }, { status: 401, headers });
	if (event.request.headers.get('origin') !== event.url.origin)
		return json({ message: 'Upload from the notebook website.' }, { status: 403, headers });
	// Local development notebooks keep files embedded in their JSON library.
	if (isLocalNotebook(event)) return json({ embed: true }, { headers });

	const mime = event.request.headers.get('content-type')?.split(';')[0].trim() ?? '';
	if (!Object.hasOwn(STORED_FILE_TYPES, mime))
		return json(
			{ message: 'Choose a PNG, JPEG, WebP, GIF, or PDF file.' },
			{ status: 415, headers }
		);
	const sha256 = event.url.searchParams.get('sha256') ?? '';
	if (!/^[a-f0-9]{64}$/.test(sha256))
		return json({ message: 'Invalid file checksum.' }, { status: 400, headers });
	const declared = Number(event.request.headers.get('content-length') ?? 0);
	if (declared > MAX_STORED_FILE_BYTES)
		return json({ message: 'Files must be at most 20 MB.' }, { status: 413, headers });
	const body = await event.request.arrayBuffer();
	if (!body.byteLength) return json({ message: 'This file is empty.' }, { status: 400, headers });
	if (body.byteLength > MAX_STORED_FILE_BYTES)
		return json({ message: 'Files must be at most 20 MB.' }, { status: 413, headers });

	const path = storedFilePath(sha256, mime as StoredFileType);
	try {
		const bucket = getDb(event.platform).storage.from(FILE_BUCKET);
		const { error } = await bucket.upload(path, body, {
			contentType: mime,
			cacheControl: '31536000',
			upsert: true
		});
		if (error) throw error;
		return json({ url: bucket.getPublicUrl(path).data.publicUrl }, { headers });
	} catch (cause) {
		console.error(
			'File upload failed:',
			cause instanceof Error ? cause.message : 'unknown storage error'
		);
		return json(
			{ message: 'The file could not be uploaded. Please try again.' },
			{ status: 503, headers }
		);
	}
};
