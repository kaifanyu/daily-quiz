import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import {
	emptyBlogDocument,
	parseBlogContent,
	serializeBlogContent
} from '../src/lib/blogs/model.ts';
import {
	applyChanges,
	attachmentDigest,
	changesAreApplied,
	changesBetween,
	hasChanges,
	snapshotFromNote,
	validateChanges
} from '../src/lib/blogs/sync-model.ts';

// Run the actual HTTP handlers against a controlled database, never production storage.
let source = await readFile(
	new URL('../src/routes/api/notes/[id]/+server.ts', import.meta.url),
	'utf8'
);
source = source
	.replace("from '@sveltejs/kit'", `from '${import.meta.resolve('@sveltejs/kit')}'`)
	.replace(
		"import { getEnv, isSupabaseConfigured } from '$lib/server/env';",
		'const getEnv = (platform) => platform; const isSupabaseConfigured = (env) => env.configured !== false;'
	)
	.replace(
		"import { getDb } from '$lib/server/services';",
		'const getDb = (platform) => platform.db;'
	)
	.replace(
		"import { deleteNote, getNote } from '$lib/server/supabase/repo';",
		'const getNote = (db, id) => db.read(id); const deleteNote = () => { throw new Error("Unexpected delete"); };'
	);
for (const module of ['model', 'sync-model']) {
	source = source.replace(
		`from '$lib/blogs/${module}'`,
		`from '${new URL(`../src/lib/blogs/${module}.ts`, import.meta.url).href}'`
	);
}
const { GET, PATCH } = await import(
	`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(source, { mode: 'transform' })).toString('base64')}`
);

const initialRevision = '2026-09-27T01:00:00.000Z';
const image = (name = 'diagram.png') => ({
	name,
	mime: 'image/png',
	data: 'data:image/png;base64,aW1hZ2U='
});
const note = () => ({
	id: 'post-1',
	created_at: initialRevision,
	updated_at: initialRevision,
	title: 'A post',
	category: 'Research',
	pinned: false,
	images: [],
	content: serializeBlogContent({
		...emptyBlogDocument(),
		markdown: '![One](attachment:one)\n\nA paragraph.',
		attachments: { one: image() }
	})
});

function harness(initial = note()) {
	let current = structuredClone(initial);
	const queries = [];
	const writes = [];
	const db = {
		failRead: false,
		failWrite: false,
		beforeUpdate: null,
		async read(id) {
			queries.push({ operation: 'read', columns: '*' });
			if (db.failRead) throw new Error('Storage unavailable');
			return current?.id === id ? structuredClone(current) : null;
		},
		from(table) {
			assert.equal(table, 'notes');
			const query = { operation: 'read', columns: '*', filters: {} };
			const builder = {
				select(columns) {
					query.columns = columns;
					return builder;
				},
				update(patch) {
					query.operation = 'update';
					query.patch = structuredClone(patch);
					return builder;
				},
				eq(key, value) {
					query.filters[key] = value;
					return builder;
				},
				async maybeSingle() {
					queries.push(structuredClone(query));
					if (query.operation === 'update' && db.beforeUpdate) {
						const callback = db.beforeUpdate;
						db.beforeUpdate = null;
						await callback();
					}
					if (db.failRead || (query.operation === 'update' && db.failWrite))
						return { data: null, error: { message: 'Storage unavailable' } };
					if (
						!current ||
						Object.entries(query.filters).some(([key, value]) => current[key] !== value)
					)
						return { data: null, error: null };
					if (query.operation === 'update') {
						current = { ...current, ...query.patch };
						writes.push(structuredClone(query.patch));
					}
					const data =
						query.columns === '*'
							? structuredClone(current)
							: Object.fromEntries(
									query.columns.split(',').map((column) => [column.trim(), current[column.trim()]])
								);
					return { data, error: null };
				}
			};
			return builder;
		}
	};
	return {
		db,
		queries,
		writes,
		get current() {
			return structuredClone(current);
		},
		set current(value) {
			current = structuredClone(value);
		},
		async patch(changes, revision = initialRevision, options = {}) {
			const body = options.legacy
				? { expected_updated_at: revision, ...changes }
				: { protocol: 2, expected_updated_at: revision, changes };
			const request = new Request('https://example.org/api/notes/post-1', {
				method: 'PATCH',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(body)
			});
			return PATCH({ params: { id: 'post-1' }, request, platform: { db } });
		},
		async get(query = '', headers = {}) {
			const url = new URL(`https://example.org/api/notes/post-1${query}`);
			return GET({
				params: { id: 'post-1' },
				url,
				request: new Request(url, { headers }),
				platform: { db }
			});
		}
	};
}

test('moving images sends only changed Markdown, independent of embedded image size', () => {
	const base = snapshotFromNote(note());
	base.document.attachments.one.data = `data:image/png;base64,${'a'.repeat(2 * 1024 * 1024)}`;
	const current = {
		...base,
		document: { ...base.document, markdown: 'A paragraph.\n\n![One](attachment:one)' }
	};
	const changes = changesBetween(base, current);
	assert.deepEqual(changes, { markdown: current.document.markdown });
	assert.ok(
		JSON.stringify({ protocol: 2, expected_updated_at: base.updated_at, changes }).length < 250
	);
	assert.equal(applyChanges(base, changes).document.attachments, base.document.attachments);
	assert.equal(hasChanges(changes), true);
	assert.equal(hasChanges(changesBetween(base, base)), false);
});

test('new attachments are added without deleting old data or mutating the base', () => {
	const base = snapshotFromNote(note());
	const current = {
		...base,
		document: { ...base.document, attachments: { two: image('two.png') } }
	};
	const changes = changesBetween(base, current);
	assert.deepEqual(Object.keys(changes.attachments), ['two']);
	const applied = applyChanges(base, changes);
	assert.deepEqual(Object.keys(applied.document.attachments), ['one', 'two']);
	assert.deepEqual(Object.keys(base.document.attachments), ['one']);
	assert.equal(changesAreApplied(applied, changes), true);
	assert.throws(
		() => applyChanges(base, { attachments: { one: image('replacement.png') } }),
		/cannot be replaced/
	);
	assert.throws(
		() =>
			changesBetween(base, {
				...base,
				document: { ...base.document, attachments: { one: image('replacement.png') } }
			}),
		/cannot be replaced/
	);
});

test('attachment IDs named like object properties remain ordinary own data', () => {
	const base = snapshotFromNote(note());
	const additions = Object.fromEntries([
		['__proto__', image()],
		['constructor', image()]
	]);
	const changes = validateChanges({ attachments: additions });
	const applied = applyChanges(base, changes);
	assert.equal(Object.hasOwn(applied.document.attachments, '__proto__'), true);
	assert.equal(Object.getPrototypeOf(applied.document.attachments), Object.prototype);
	assert.deepEqual(Object.keys(changesBetween(base, applied).attachments), [
		'__proto__',
		'constructor'
	]);
});

test('v2 saves preserve every embedded image and return only compact revision metadata', async () => {
	const h = harness();
	const response = await h.patch({ markdown: 'Moved text\n\n![One](attachment:one)' });
	assert.equal(response.status, 200);
	const ack = await response.json();
	assert.deepEqual(Object.keys(ack).sort(), ['id', 'updated_at']);
	assert.notEqual(ack.updated_at, initialRevision);
	assert.deepEqual(
		parseBlogContent(h.current.content).attachments,
		parseBlogContent(note().content).attachments
	);
	assert.equal(h.queries.at(-1).columns, 'id, updated_at');
	assert.equal(h.queries.at(-1).filters.updated_at, initialRevision);
	assert.equal(response.headers.get('cache-control'), 'private, no-store');
});

test('metadata saves never rewrite the large content column and normalize empty labels', async () => {
	const h = harness();
	await h.patch({ title: ' ', category: '  New category  ', pinned: true });
	assert.equal(h.current.title, 'Untitled post');
	assert.equal(h.current.category, 'New category');
	assert.equal(h.current.pinned, true);
	assert.equal(Object.hasOwn(h.writes[0], 'content'), false);
	assert.equal(h.current.content, note().content);
});

test('lost-response retries are idempotent and request a refresh for unrelated concurrent changes', async () => {
	const h = harness();
	const changes = { markdown: 'Saved text', attachments: { two: image('two.png') } };
	const first = await (await h.patch(changes)).json();
	const retry = await (await h.patch(changes)).json();
	assert.deepEqual(retry, { ...first, refresh: true });
	assert.equal(h.writes.length, 1);
	h.current = { ...h.current, title: 'Other view title', updated_at: '2026-10-01T00:00:00.000Z' };
	const later = await (await h.patch(changes)).json();
	assert.equal(later.refresh, true);
	assert.equal(later.updated_at, h.current.updated_at);
	assert.equal(h.current.title, 'Other view title');
	assert.equal(h.writes.length, 1);
});

test('simultaneous divergent writes allow one winner and never overwrite it', async () => {
	const h = harness();
	const responses = await Promise.all([
		h.patch({ markdown: 'First' }),
		h.patch({ markdown: 'Second' })
	]);
	assert.deepEqual(responses.map((response) => response.status).sort(), [200, 409]);
	assert.equal(h.writes.length, 1);
	const conflict = await responses.find((response) => response.status === 409).json();
	assert.equal(conflict.updated_at, h.current.updated_at);
	assert.equal(Object.hasOwn(conflict, 'content'), false);
	assert.equal(parseBlogContent(h.current.content).markdown, 'First');
});

test('simultaneous identical writes resolve once without false conflicts or duplicate revisions', async () => {
	const h = harness();
	const responses = await Promise.all([
		h.patch({ markdown: 'Same' }),
		h.patch({ markdown: 'Same' })
	]);
	assert.deepEqual(
		responses.map((response) => response.status),
		[200, 200]
	);
	assert.equal(h.writes.length, 1);
	const [first, retry] = await Promise.all(responses.map((response) => response.json()));
	assert.equal(first.updated_at, retry.updated_at);
	assert.equal(retry.refresh, true);
});

test('stale deltas and attachment collisions cannot replace concurrent data', async () => {
	const h = harness();
	await h.patch({ markdown: 'Other view edit' });
	assert.equal((await h.patch({ markdown: 'Stale editor' })).status, 409);
	await assert.rejects(
		h.patch({ attachments: { one: image('replacement.png') } }, h.current.updated_at),
		{ status: 400 }
	);
	assert.equal(h.writes.length, 1);
	assert.equal(parseBlogContent(h.current.content).markdown, 'Other view edit');
});

test('legacy whole-document saves keep their response and CAS behavior', async () => {
	const h = harness();
	const document = { ...parseBlogContent(note().content), markdown: 'Older browser' };
	const saved = await (
		await h.patch({ content: serializeBlogContent(document) }, initialRevision, { legacy: true })
	).json();
	assert.equal(saved.content, serializeBlogContent(document));
	assert.equal(h.queries.at(-1).columns, '*');
	assert.equal((await h.patch({ title: 'Stale' }, initialRevision, { legacy: true })).status, 409);
	assert.equal(h.current.title, note().title);
});

test('unchanged polling selects only revisions and returns empty 304 responses', async () => {
	for (const options of [
		{ query: `?since=${encodeURIComponent(initialRevision)}`, headers: {} },
		{ query: '', headers: { 'if-none-match': `W/${JSON.stringify(initialRevision)}` } }
	]) {
		const h = harness();
		const response = await h.get(options.query, options.headers);
		assert.equal(response.status, 304);
		assert.equal(await response.text(), '');
		assert.equal(response.headers.get('etag'), JSON.stringify(initialRevision));
		assert.deepEqual(
			h.queries.map((query) => query.columns),
			['id, updated_at']
		);
	}
});

test('changed polling returns a complete validated snapshot and private revision header', async () => {
	const h = harness();
	const response = await h.get('?since=old');
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), snapshotFromNote(note()));
	assert.equal(response.headers.get('cache-control'), 'private, no-store');
	assert.equal(response.headers.get('etag'), JSON.stringify(initialRevision));
});

test('changed text polling reuses an identical cached image map without transferring image bytes', async () => {
	const h = harness();
	const baseline = snapshotFromNote(h.current);
	const digest = await attachmentDigest(baseline.document.attachments);
	assert.match(digest, /^[a-f0-9]{64}$/);
	assert.equal(await attachmentDigest(baseline.document.attachments), digest);
	await h.patch({ markdown: 'Updated paragraph with the same images.' });
	const response = await h.get(`?since=${initialRevision}&attachments_digest=${digest}`);
	assert.equal(response.status, 200);
	const body = await response.json();
	assert.equal(body.attachments_unchanged, true);
	assert.deepEqual(body.document.attachments, {});
	assert.equal(body.document.markdown, 'Updated paragraph with the same images.');
	assert.equal(JSON.stringify(body).includes('data:image/'), false);
	assert.deepEqual(
		{ ...body.document, attachments: baseline.document.attachments },
		parseBlogContent(h.current.content)
	);
});

test('cached-image digest detects legacy replacements of the same ID and any image metadata change', async () => {
	for (const replacement of [
		{ ...image(), data: 'data:image/png;base64,YW5vdGhlcg==' },
		{ ...image(), name: 'renamed.png' },
		{ name: 'diagram.png', mime: 'image/jpeg', data: 'data:image/jpeg;base64,aW1hZ2U=' }
	]) {
		const h = harness();
		const baseline = snapshotFromNote(h.current);
		const digest = await attachmentDigest(baseline.document.attachments);
		const document = { ...baseline.document, attachments: { one: replacement } };
		await h.patch({ content: serializeBlogContent(document) }, initialRevision, { legacy: true });
		const body = await (
			await h.get(`?since=${initialRevision}&attachments_digest=${digest}`)
		).json();
		assert.equal(body.attachments_unchanged, undefined);
		assert.deepEqual(body.document.attachments, document.attachments);
	}
});

test('new images invalidate a cached map digest and malformed digests safely fall back to full reads', async () => {
	const h = harness();
	const baseline = snapshotFromNote(h.current);
	const digest = await attachmentDigest(baseline.document.attachments);
	await h.patch({ attachments: { two: image('second.png') } });
	for (const value of [digest, '', 'invalid', 'a'.repeat(65), 'g'.repeat(64)]) {
		const body = await (
			await h.get(`?since=${initialRevision}&attachments_digest=${value}`)
		).json();
		assert.equal(body.attachments_unchanged, undefined);
		assert.deepEqual(Object.keys(body.document.attachments), ['one', 'two']);
	}
});

test('invalid deltas are rejected before writing and storage failures are retryable', async () => {
	const h = harness();
	for (const changes of [
		null,
		[],
		{},
		{ pinned: 'false' },
		{ markdown: 1 },
		{ content: 'unsupported' },
		{ attachments: null },
		{ attachments: { one: { ...image(), mime: 'image/svg+xml' } } },
		{ author: 'x'.repeat(201) }
	]) {
		await assert.rejects(h.patch(changes), { status: 400 });
	}
	assert.equal(h.writes.length, 0);
	h.db.failWrite = true;
	await assert.rejects(h.patch({ markdown: 'Unsaved' }), { status: 503 });
	h.db.failRead = true;
	await assert.rejects(h.patch({ markdown: 'Unsaved' }), { status: 503 });
	await assert.rejects(h.get(`?since=${initialRevision}`), { status: 503 });
	assert.equal(h.current.content, note().content);
});
