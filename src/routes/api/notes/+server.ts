import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getEnv, isSupabaseConfigured } from '$lib/server/env';
import { getDb } from '$lib/server/services';
import { createNote } from '$lib/server/supabase/repo';
import { emptyBlogDocument, serializeBlogContent } from '$lib/blogs/model';

/** Create a new, empty note and return it (the editor redirects to its id). */
export const POST: RequestHandler = async ({ request, platform }) => {
	if (!isSupabaseConfigured(getEnv(platform))) throw error(400, 'Supabase is not configured.');
	const db = getDb(platform);
	const body = (await request.json().catch(() => ({}))) as { category?: unknown };
	const category =
		typeof body.category === 'string' && body.category.trim() ? body.category.trim() : 'General';
	if (category.length > 100) throw error(400, 'Category is too long.');
	const note = await createNote(db, {
		title: 'Untitled post',
		category,
		content: serializeBlogContent(emptyBlogDocument()),
		images: []
	});
	return json(note, { headers: { 'cache-control': 'private, no-store' } });
};
