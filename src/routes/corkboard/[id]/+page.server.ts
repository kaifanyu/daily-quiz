import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { boardIdSchema } from '$lib/corkboard/collection';
import { readPublishedBoard } from '$lib/server/corkboard/storage';

export const load: PageServerLoad = async (event) => {
	const id = event.params.id;
	if (!boardIdSchema.safeParse(id).success) error(404, 'Corkboard not found');
	try {
		return { boardId: id, published: await readPublishedBoard(event, id), boardError: '' };
	} catch (cause) {
		if (cause && typeof cause === 'object' && 'status' in cause && cause.status === 404)
			error(404, 'Corkboard not found');
		return {
			boardId: id,
			published: null,
			boardError: 'This corkboard could not be loaded. Please reload to retry.'
		};
	}
};
