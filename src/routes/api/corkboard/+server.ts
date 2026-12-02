import { json } from '@sveltejs/kit';
import type { RequestHandler } from '@sveltejs/kit';
import { MAX_BOARD_BYTES } from '$lib/corkboard/published';
import { getNotebookAccess } from '$lib/server/labbook/auth';
import { readPublishedBoard, savePublishedBoard } from '$lib/server/corkboard/storage';
import { boardIdSchema } from '$lib/corkboard/collection';

const headers = { 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' };
function failure(error: unknown) {
	const status =
		error && typeof error === 'object' && 'status' in error && typeof error.status === 'number'
			? error.status
			: 503;
	const message =
		status === 404
			? 'This corkboard could not be found. Return to the corkboards dashboard.'
			: status === 409
				? 'Another tab saved a newer board. Export your draft, reload, then import it if you want to replace the website board.'
				: [400, 413].includes(status) && error instanceof Error
					? error.message
					: 'The website board could not be opened or saved. Retry shortly; your previous save is preserved.';
	return json({ message }, { status, headers });
}
export const GET: RequestHandler = async (event) => {
	const id = event.params.id ?? 'default';
	if (!boardIdSchema.safeParse(id).success)
		return json({ message: 'Corkboard not found.' }, { status: 404, headers });
	try {
		return json(await readPublishedBoard(event, id), { headers });
	} catch (error) {
		return failure(error);
	}
};
export const PUT: RequestHandler = async (event) => {
	if (!(await getNotebookAccess(event)).canEdit)
		return json({ message: 'Sign in before saving the corkboard.' }, { status: 401, headers });
	if (event.request.headers.get('origin') !== event.url.origin)
		return json({ message: 'Save from the corkboard website.' }, { status: 403, headers });
	const id = event.params.id ?? 'default';
	if (!boardIdSchema.safeParse(id).success)
		return json({ message: 'Corkboard not found.' }, { status: 404, headers });
	if (!event.request.headers.get('content-type')?.startsWith('application/json'))
		return json({ message: 'The board must be JSON.' }, { status: 415, headers });
	const reader = event.request.body?.getReader();
	if (!reader) return json({ message: 'No board was provided.' }, { status: 400, headers });
	try {
		const decoder = new TextDecoder();
		let bytes = 0,
			raw = '';
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			bytes += value.byteLength;
			if (bytes > MAX_BOARD_BYTES) {
				await reader.cancel();
				return json({ message: 'The board exceeds 20 MB.' }, { status: 413, headers });
			}
			raw += decoder.decode(value, { stream: true });
		}
		raw += decoder.decode();
		let parsed: unknown;
		try {
			parsed = JSON.parse(raw);
		} catch {
			return json({ message: 'Invalid board JSON.' }, { status: 400, headers });
		}
		return json(await savePublishedBoard(event, parsed, id), { headers });
	} catch (error) {
		return failure(error);
	} finally {
		reader.releaseLock();
	}
};
