import type { PageServerLoad } from './$types';
import { tryGetDb } from '$lib/server/services';
import { listNotes } from '$lib/server/supabase/repo';
import { isBlogContent, parseBlogSummary } from '$lib/blogs/model';
import { blogExcerpt, readingMinutes } from '$lib/blogs/render';

// Only the blog index needs the complete post list. Keeping this on the page
// prevents every article request from loading and parsing all embedded drawings.
export const load: PageServerLoad = async ({ platform }) => {
	const db = tryGetDb(platform);
	if (!db) return { configured: false, notes: [] };
	const notes = (await listNotes(db)).filter((note) => isBlogContent(note.content));
	return {
		configured: true,
		notes: notes.map((n) => {
			const document = parseBlogSummary(n.content);
			return {
				id: n.id,
				title: n.title,
				category: n.category,
				pinned: n.pinned,
				updated_at: n.updated_at,
				created_at: n.created_at,
				description: document.description || blogExcerpt(document.markdown),
				author: document.author,
				readTime: readingMinutes(document.markdown)
			};
		})
	};
};
