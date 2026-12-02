import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import type { Note } from '$lib/types/quiz';
import { getEnv, isSupabaseConfigured } from '$lib/server/env';
import { getDb } from '$lib/server/services';
import { deleteNote, getNote } from '$lib/server/supabase/repo';
import {
	isBlogContent,
	MAX_BLOG_BYTES,
	parseBlogContent,
	serializeBlogContent,
	serializeValidatedBlogContent
} from '$lib/blogs/model';
import {
	applyChanges,
	attachmentDigest,
	changesAreApplied,
	hasChanges,
	snapshotFromNote,
	validateChanges,
	type BlogChanges,
	type BlogSnapshot
} from '$lib/blogs/sync-model';

const headers = { 'cache-control': 'private, no-store' };

async function readNote(db: ReturnType<typeof getDb>, id: string): Promise<Note> {
	let current: Note | null;
	try {
		current = await getNote(db, id);
	} catch {
		throw error(503, 'Blog storage is temporarily unavailable. Please try again.');
	}
	if (!current || !isBlogContent(current.content)) throw error(404, 'Post not found.');
	return current;
}

function snapshot(note: Note): BlogSnapshot {
	try {
		return snapshotFromNote(note);
	} catch {
		throw error(503, 'This post could not be read. Please try again.');
	}
}

const revisionHeaders = (revision: string) => ({ ...headers, etag: JSON.stringify(revision) });

/** Polling unchanged posts reads only their revision, without transferring image payloads. */
export const GET: RequestHandler = async ({ params, request, url, platform }) => {
	if (!isSupabaseConfigured(getEnv(platform))) throw error(503, 'Blog storage is not configured.');
	const db = getDb(platform);
	const since = url.searchParams.get('since');
	const conditional = request.headers.get('if-none-match');
	if (since || conditional) {
		const { data, error: failure } = await db
			.from('notes')
			.select('id, updated_at')
			.eq('id', params.id)
			.maybeSingle();
		if (failure) throw error(503, 'Blog storage is temporarily unavailable. Please try again.');
		if (!data) throw error(404, 'Post not found.');
		const etag = JSON.stringify(data.updated_at);
		if (
			since === data.updated_at ||
			conditional?.split(',').some((tag) => tag.trim().replace(/^W\//, '') === etag)
		)
			return new Response(null, { status: 304, headers: revisionHeaders(data.updated_at) });
	}
	const current = await readNote(db, params.id);
	const latest = snapshot(current);
	const knownDigest = url.searchParams.get('attachments_digest');
	if (
		knownDigest &&
		/^[a-f0-9]{64}$/i.test(knownDigest) &&
		(await attachmentDigest(latest.document.attachments)) === knownDigest.toLowerCase()
	)
		return json(
			{
				...latest,
				document: { ...latest.document, attachments: {} },
				attachments_unchanged: true
			},
			{ headers: revisionHeaders(current.updated_at) }
		);
	return json(latest, { headers: revisionHeaders(current.updated_at) });
};

async function readPatch(request: Request): Promise<Record<string, unknown>> {
	if (!request.headers.get('content-type')?.startsWith('application/json'))
		throw error(415, 'A blog update must be JSON.');
	const reader = request.body?.getReader();
	if (!reader) throw error(400, 'No post was provided.');
	const decoder = new TextDecoder();
	let text = '',
		bytes = 0;
	while (true) {
		const chunk = await reader.read();
		if (chunk.done) break;
		bytes += chunk.value.byteLength;
		if (bytes > MAX_BLOG_BYTES + 1024 * 1024) {
			await reader.cancel();
			throw error(413, 'A post must be smaller than 50 MB.');
		}
		text += decoder.decode(chunk.value, { stream: true });
	}
	text += decoder.decode();
	try {
		const body = JSON.parse(text);
		if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
		return body;
	} catch {
		throw error(400, 'Invalid post update.');
	}
}

function legacyPatch(body: Record<string, unknown>) {
	const patch: Partial<Pick<Note, 'title' | 'category' | 'content' | 'pinned'>> = {};
	for (const field of ['title', 'category'] as const) {
		if (body[field] !== undefined) {
			if (typeof body[field] !== 'string' || body[field].length > (field === 'title' ? 1000 : 100))
				throw error(400, `Invalid ${field}.`);
			patch[field] = body[field].trim() || (field === 'title' ? 'Untitled post' : 'General');
		}
	}
	if (body.content !== undefined) {
		if (typeof body.content !== 'string' || !isBlogContent(body.content))
			throw error(400, 'Invalid blog format.');
		try {
			patch.content = serializeBlogContent(parseBlogContent(body.content));
		} catch (cause) {
			throw error(400, cause instanceof Error ? cause.message : 'Invalid blog document.');
		}
	}
	if (body.pinned !== undefined) {
		if (typeof body.pinned !== 'boolean') throw error(400, 'Invalid pinned value.');
		patch.pinned = body.pinned;
	}
	if (Object.keys(patch).length === 0) throw error(400, 'Nothing to update.');
	return patch;
}

function conflict(current: Note) {
	return json(
		{
			message: 'This post changed in another view. Synchronize it before retrying.',
			id: current.id,
			updated_at: current.updated_at
		},
		{ status: 409, headers }
	);
}

/** Atomic compare-and-swap prevents a stale editor from overwriting another view. */
export const PATCH: RequestHandler = async ({ params, request, platform }) => {
	if (!isSupabaseConfigured(getEnv(platform))) throw error(503, 'Blog storage is not configured.');
	const db = getDb(platform);
	const body = await readPatch(request);
	if (
		typeof body.expected_updated_at !== 'string' ||
		body.expected_updated_at.length > 64 ||
		!Number.isFinite(Date.parse(body.expected_updated_at))
	)
		throw error(400, 'Reload the post before saving.');
	if (body.protocol !== undefined && body.protocol !== 2)
		throw error(400, 'Unsupported blog save protocol.');
	const current = await readNote(db, params.id);
	let changes: BlogChanges | null = null;
	let patch: ReturnType<typeof legacyPatch>;
	if (body.protocol === 2) {
		try {
			changes = validateChanges(body.changes);
			if (!hasChanges(changes)) throw new Error('Nothing to update.');
		} catch (cause) {
			throw error(400, cause instanceof Error ? cause.message : 'Invalid blog changes.');
		}
		const base = snapshot(current);
		if (changesAreApplied(base, changes))
			return json(
				{
					id: current.id,
					updated_at: current.updated_at,
					...(body.expected_updated_at !== current.updated_at ? { refresh: true } : {})
				},
				{ headers }
			);
		if (body.expected_updated_at !== current.updated_at) return conflict(current);
		try {
			const desired = applyChanges(base, changes);
			patch = {};
			for (const field of ['title', 'category', 'pinned'] as const) {
				if (changes[field] !== undefined) Object.assign(patch, { [field]: desired[field] });
			}
			if (
				Object.keys(changes).some((field) =>
					['markdown', 'description', 'author', 'attachments'].includes(field)
				)
			)
				patch.content = serializeValidatedBlogContent(desired.document);
		} catch (cause) {
			throw error(400, cause instanceof Error ? cause.message : 'Invalid blog document.');
		}
	} else patch = legacyPatch(body);
	const result = await db
		.from('notes')
		.update({
			...patch,
			updated_at: new Date(Math.max(Date.now(), Date.parse(current.updated_at) + 1)).toISOString()
		})
		.eq('id', params.id)
		.eq('updated_at', body.expected_updated_at)
		.select(changes ? 'id, updated_at' : '*')
		.maybeSingle();
	if (result.error)
		throw error(503, 'The post could not be saved. Your draft is still in this browser.');
	if (!result.data) {
		const latest = await readNote(db, params.id);
		// A successful save whose response was lost is safe to retry, even across tabs.
		if (changes && changesAreApplied(snapshot(latest), changes))
			return json({ id: latest.id, updated_at: latest.updated_at, refresh: true }, { headers });
		return conflict(latest);
	}
	return json(result.data, { headers });
};

export const DELETE: RequestHandler = async ({ params, platform }) => {
	if (!isSupabaseConfigured(getEnv(platform))) throw error(503, 'Blog storage is not configured.');
	const db = getDb(platform);
	const note = await getNote(db, params.id);
	if (!note || !isBlogContent(note.content)) throw error(404, 'Post not found.');
	await deleteNote(db, params.id);
	return json({ ok: true }, { headers });
};
