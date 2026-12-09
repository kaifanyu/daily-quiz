import { error, redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { tryGetDb } from '$lib/server/services';
import { getNote } from '$lib/server/supabase/repo';
import { isBlogContent } from '$lib/blogs/model';
import { libraryHasConcept } from '$lib/server/labbook/storage';

export const load: PageServerLoad = async ({ params, platform }) => {
	if (!/^[a-f0-9-]{36}$/i.test(params.id)) throw error(404, 'Post not found.');
	const db = tryGetDb(platform);
	if (!db) throw error(503, 'This blog is not available yet.');
	const note = await getNote(db, params.id);
	if (!note || !isBlogContent(note.content)) {
		// Old note links moved into Concepts. Ask the database whether that concept
		// exists instead of downloading the whole library for every unknown URL.
		const conceptId = `legacy-note-${params.id.toLowerCase()}`;
		if (await libraryHasConcept(platform, conceptId).catch(() => false))
			redirect(303, `/#/concept/${conceptId}`);
		throw error(404, 'Post not found.');
	}
	return { note };
};
