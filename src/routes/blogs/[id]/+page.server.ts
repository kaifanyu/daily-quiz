import { error, redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { tryGetDb } from '$lib/server/services';
import { getNote } from '$lib/server/supabase/repo';
import { isBlogContent } from '$lib/blogs/model';
import { readLibrary } from '$lib/server/labbook/storage';

export const load: PageServerLoad = async ({ params, platform }) => {
	if (!/^[a-f0-9-]{36}$/i.test(params.id)) throw error(404, 'Post not found.');
	const db = tryGetDb(platform);
	if (!db) throw error(503, 'This blog is not available yet.');
	const note = await getNote(db, params.id);
	if (!note || !isBlogContent(note.content)) {
		const library = await readLibrary(platform);
		const concept = library.concepts.find((item) => item.id === `legacy-note-${params.id}`);
		if (concept) redirect(303, `/#/concept/${concept.id}`);
		throw error(404, 'Post not found.');
	}
	return { note };
};
