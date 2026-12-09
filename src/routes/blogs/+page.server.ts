import type { SupabaseClient } from '@supabase/supabase-js';
import type { PageServerLoad } from './$types';
import { tryGetDb } from '$lib/server/services';
import { listNotes } from '$lib/server/supabase/repo';
import { isBlogContent, parseBlogSummary } from '$lib/blogs/model';
import { blogExcerpt, readingMinutes } from '$lib/blogs/render';

/** Cached in `notes.summary` so the index never downloads post bodies or images. */
interface BlogSummary {
	v: 1;
	updated_at: string;
	blog: boolean;
	description: string;
	author: string;
	readTime: number;
}
interface IndexRow {
	id: string;
	title: string;
	category: string;
	pinned: boolean;
	updated_at: string;
	created_at: string;
	summary: BlogSummary | null;
}

const LIST_COLUMNS = 'id,title,category,pinned,updated_at,created_at';

function summarize(content: string, updated_at: string): BlogSummary {
	if (!isBlogContent(content))
		return { v: 1, updated_at, blog: false, description: '', author: '', readTime: 0 };
	const document = parseBlogSummary(content);
	return {
		v: 1,
		updated_at,
		blog: true,
		description: document.description || blogExcerpt(document.markdown),
		author: document.author,
		readTime: readingMinutes(document.markdown)
	};
}

/**
 * Reads list columns plus cached summaries. Only posts saved since their summary was cached
 * are read in full, then their summary is refreshed. Returns null if `notes.summary` does
 * not exist yet (migration 0007 not applied), so the caller can use the older full read.
 */
async function summarizedRows(db: SupabaseClient): Promise<IndexRow[] | null> {
	const { data, error } = await db
		.from('notes')
		.select(`${LIST_COLUMNS},summary`)
		.order('pinned', { ascending: false })
		.order('updated_at', { ascending: false });
	if (error) return null;
	const rows = data as IndexRow[];
	const stale = rows.filter(
		(row) => row.summary?.v !== 1 || row.summary.updated_at !== row.updated_at
	);
	if (!stale.length) return rows;
	const { data: contents, error: readError } = await db
		.from('notes')
		.select('id,content,updated_at')
		.in(
			'id',
			stale.map((row) => row.id)
		);
	if (readError) return null;
	const byId = new Map(
		(contents as { id: string; content: string; updated_at: string }[]).map((row) => [row.id, row])
	);
	await Promise.all(
		stale.map(async (row) => {
			const source = byId.get(row.id);
			if (!source) {
				row.summary = null;
				return;
			}
			row.updated_at = source.updated_at;
			row.summary = summarize(source.content, source.updated_at);
			// Leave updated_at untouched: blog editors use it as the post's revision.
			await db
				.from('notes')
				.update({ summary: row.summary })
				.eq('id', row.id)
				.eq('updated_at', source.updated_at);
		})
	);
	return rows;
}

export const load: PageServerLoad = async ({ platform }) => {
	const db = tryGetDb(platform);
	if (!db) return { configured: false, notes: [] };
	let rows = await summarizedRows(db);
	if (!rows) {
		console.warn('Blog summaries unavailable; reading full posts. Apply migration 0007.');
		rows = (await listNotes(db)).map((note) => ({
			...note,
			summary: summarize(note.content, note.updated_at)
		}));
	}
	return {
		configured: true,
		notes: rows
			.filter((row) => row.summary?.blog)
			.map((row) => ({
				id: row.id,
				title: row.title,
				category: row.category,
				pinned: row.pinned,
				updated_at: row.updated_at,
				created_at: row.created_at,
				description: row.summary!.description,
				author: row.summary!.author,
				readTime: row.summary!.readTime
			}))
	};
};
