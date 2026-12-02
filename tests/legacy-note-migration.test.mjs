import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { emptyLibrary, emptyNotes } from '../src/lib/labbook/model.ts';
import {
	isModernBlogContent,
	legacyNoteConcept,
	legacyNoteMarkdown
} from '../src/lib/blogs/legacy.ts';

// Exercise the real migration core while prohibiting accidental database access in these fixtures.
const migrationUrl = new URL('../src/lib/server/labbook/migrate-notes.ts', import.meta.url);
let source = await readFile(migrationUrl, 'utf8');
source = source
	.replace(
		"from '../../blogs/legacy.ts'",
		`from '${new URL('../src/lib/blogs/legacy.ts', import.meta.url).href}'`
	)
	.replace(
		"from '../../labbook/model.ts'",
		`from '${new URL('../src/lib/labbook/model.ts', import.meta.url).href}'`
	)
	.replace(
		"import { getDb } from '../services';",
		'const getDb = () => { throw new Error("Unexpected database access"); };'
	)
	.replace(
		"import { LabbookStorageError, readLibrary, saveLibrary } from './storage';",
		`
class LabbookStorageError extends Error {
 constructor(code, message, status) { super(message); this.code = code; this.status = status; }
}
const readLibrary = getDb;
const saveLibrary = getDb;
`
	);
const { planLegacyNoteMigration, runLegacyNoteMigration } = await import(
	`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(source, { mode: 'transform' })).toString('base64')}`
);

const date = '2026-09-24T00:00:00.000Z';
const note = (overrides = {}) => ({
	id: 'note-1',
	created_at: date,
	updated_at: date,
	title: 'Feedback control',
	category: 'Robotics',
	content: '<p>Original note</p>',
	images: [],
	pinned: true,
	...overrides
});
const image = {
	path: 'note-1/diagram.png',
	name: 'Control diagram',
	url: 'https://storage.example/diagram.png'
};

function harness(initialNotes = [note()], initialLibrary = emptyLibrary()) {
	let library = structuredClone(initialLibrary);
	let notes = structuredClone(initialNotes);
	const events = [];
	const services = {
		async readNotes() {
			events.push('read-notes');
			return structuredClone(notes);
		},
		async readLibrary() {
			events.push('read-library');
			return structuredClone(library);
		},
		async saveLibrary(state) {
			events.push('save');
			assert.equal(state.revision, library.revision);
			library = { ...structuredClone(state), revision: state.revision + 1 };
			return { revision: library.revision };
		},
		async removeUnchangedNote(original) {
			events.push('delete');
			assert.ok(library.concepts.find((concept) => concept.id === `legacy-note-${original.id}`));
			const current = notes.find((entry) => entry.id === original.id);
			if (!current || current.updated_at !== original.updated_at) return false;
			notes = notes.filter((entry) => entry.id !== original.id);
			return true;
		}
	};
	return {
		services,
		events,
		get library() {
			return library;
		},
		get notes() {
			return notes;
		},
		request: {
			expectedNotes: structuredClone(
				initialNotes.filter((entry) => !isModernBlogContent(entry.content))
			),
			expectedRevision: initialLibrary.revision
		}
	};
}

test('HTML conversion preserves structure, entities, code, equations and image URLs', () => {
	const markdown = legacyNoteMarkdown(
		note({
			content:
				'<h2>Control &amp; stability</h2><p><strong>Bold</strong> and <em>italic</em> <s>old</s>.</p>' +
				'<blockquote><p>Remember</p></blockquote><ul><li><p>First</p><ul><li>Nested</li></ul></li></ul>' +
				'<pre><code class="language-python">if x &lt; 2:\n    y = 3</code></pre>' +
				'<p>$\\alpha + \\beta$ and \\(x^2\\)</p>' +
				'<p><a href="https://example.org/paper?q=1&amp;x=2">Paper</a></p>' +
				'<img src="https://storage.example/diagram.png" alt="A [diagram]" title="Loop">',
			images: [image]
		})
	);
	assert.match(markdown, /## Control & stability/);
	assert.match(markdown, /\*\*Bold\*\* and \*italic\* ~~old~~/);
	assert.match(markdown, /> Remember/);
	assert.match(markdown, /First[\s\S]+Nested/);
	assert.match(markdown, /```python\nif x < 2:\n    y = 3\n```/);
	assert.ok(markdown.includes('$\\alpha + \\beta$'));
	assert.ok(markdown.includes('\\(x^2\\)'));
	assert.ok(markdown.includes('[Paper](<https://example.org/paper?q=1&x=2>)'));
	assert.ok(markdown.includes('![A \\[diagram\\]](<https://storage.example/diagram.png> "Loop")'));
	assert.equal(markdown.match(/storage\.example\/diagram\.png/g)?.length, 1);
});

test('the browser Turndown export used by Wrangler works without a global document', async () => {
	const converterUrl = new URL('../src/lib/blogs/legacy.ts', import.meta.url);
	const converter = (await readFile(converterUrl, 'utf8'))
		.replace(
			"from 'turndown'",
			`from '${import.meta.resolve('turndown/lib/turndown.browser.cjs.js')}'`
		)
		.replace("from '@mixmark-io/domino'", `from '${import.meta.resolve('@mixmark-io/domino')}'`)
		.replace(
			"from '../labbook/model.ts'",
			`from '${new URL('../src/lib/labbook/model.ts', import.meta.url).href}'`
		);
	const browser = await import(
		`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(converter, { mode: 'transform' })).toString('base64')}`
	);
	assert.equal(typeof globalThis.document, 'undefined');
	const markdown = browser.legacyNoteMarkdown(
		note({
			content:
				'<h2>Worker conversion</h2><p>Text &amp; symbols.</p><img src="https://example.org/image.png">'
		})
	);
	assert.match(markdown, /## Worker conversion/);
	assert.match(markdown, /Text & symbols/);
	assert.match(markdown, /!\[\]\(<https:\/\/example.org\/image.png>\)/);
});

test('Tiptap checked and unchecked tasks remain editable Markdown checkboxes', () => {
	const markdown = legacyNoteMarkdown(
		note({
			content:
				'<ul data-type="taskList"><li data-type="taskItem" data-checked="true"><label><input type="checkbox" checked></label><div><p>Done</p></div></li><li data-type="taskItem" data-checked="false"><div><p>Next</p></div></li></ul>'
		})
	);
	assert.match(markdown, /- \[x\] Done/);
	assert.match(markdown, /- \[ \] Next/);
});

test('unreferenced image metadata survives and active HTML cannot become executable Markdown', () => {
	const markdown = legacyNoteMarkdown(
		note({
			content:
				'<p>Keep me</p><script>bad()</script><style>body{display:none}</style><img src="https://storage.example/safe.png" onerror="bad()" style="width:1px">',
			images: [image]
		})
	);
	assert.match(markdown, /Keep me/);
	assert.match(markdown, /storage\.example\/safe\.png/);
	assert.match(markdown, /Control diagram/);
	assert.doesNotMatch(markdown, /bad\(\)|onerror|<script|display:none|style=/);
	assert.throws(
		() => legacyNoteMarkdown(note({ content: '<img src="javascript:alert(1)">' })),
		/unsupported/
	);
});

test('conversion preserves title, category, pinned state and exact timestamps', () => {
	const input = note();
	const concept = legacyNoteConcept(input);
	assert.deepEqual(concept, {
		id: 'legacy-note-note-1',
		title: input.title,
		tags: ['Robotics', 'pinned'],
		url: '',
		addedAt: input.created_at,
		updatedAt: input.updated_at,
		notes: { ...emptyNotes('concept'), 'what-it-does': 'Original note' }
	});
});

test('planning preserves the entire existing library, skips modern posts, and does not mutate inputs', () => {
	const library = emptyLibrary();
	library.concepts.push({ ...legacyNoteConcept(note({ id: 'existing' })), id: 'existing-concept' });
	library.attachments.image = {
		name: 'image.png',
		mime: 'image/png',
		data: 'data:image/png;base64,aW1hZ2U='
	};
	const notes = [
		note(),
		note({
			id: 'modern',
			content: JSON.stringify({ format: 'labbook-blog', version: 1, markdown: 'New post' })
		})
	];
	const original = structuredClone({ library, notes });
	const plan = planLegacyNoteMigration(notes, library);
	assert.equal(plan.added, 1);
	assert.equal(plan.skippedModern, 1);
	assert.deepEqual(plan.state.concepts[0], library.concepts[0]);
	assert.deepEqual(plan.state.attachments, library.attachments);
	assert.deepEqual({ library, notes }, original);
});

test('same-content retries are idempotent and conflicting concepts cannot be overwritten', () => {
	const first = planLegacyNoteMigration([note()], emptyLibrary());
	const retry = planLegacyNoteMigration([note()], first.state);
	assert.equal(retry.added, 0);
	assert.equal(retry.alreadyPresent, 1);
	first.state.concepts[0].notes['what-it-does'] = 'Edited independently';
	assert.throws(() => planLegacyNoteMigration([note()], first.state), /different content/);
});

test('dry-run performs no writes or deletes', async () => {
	const h = harness();
	const result = await runLegacyNoteMigration(h.services, { ...h.request, dryRun: true });
	assert.equal(result.added, 1);
	assert.equal(result.deleted, 0);
	assert.equal(h.library.concepts.length, 0);
	assert.equal(h.notes.length, 1);
	assert.ok(!h.events.includes('save') && !h.events.includes('delete'));
});

test('migration verifies persisted concepts before deleting any original rows', async () => {
	const h = harness([note({ images: [image] })]);
	const result = await runLegacyNoteMigration(h.services, h.request);
	assert.equal(result.deleted, 1);
	assert.equal(h.notes.length, 0);
	assert.ok(h.library.concepts[0].notes['what-it-does'].includes(image.url));
	assert.deepEqual(h.events.slice(-3), ['save', 'read-library', 'delete']);
});

test('a backup mismatch or concurrent library revision blocks all mutations', async () => {
	for (const mutate of [
		(h) => (h.request.expectedNotes[0].content = '<p>Old backup</p>'),
		(h) => h.request.expectedRevision++,
		(h) => h.notes.push(note({ id: 'new-note' }))
	]) {
		const h = harness();
		mutate(h);
		await assert.rejects(runLegacyNoteMigration(h.services, h.request), /changed after the backup/);
		assert.ok(!h.events.includes('save') && !h.events.includes('delete'));
	}
});

test('CAS conflicts and unconfirmed saves retain all source notes', async () => {
	for (const saveLibrary of [
		async () => {
			throw new Error('revision conflict');
		},
		async () => ({ revision: 42 })
	]) {
		const h = harness();
		h.services.saveLibrary = saveLibrary;
		await assert.rejects(runLegacyNoteMigration(h.services, h.request));
		assert.equal(h.notes.length, 1);
		assert.ok(!h.events.includes('delete'));
	}
});

test('verification failure prevents original-row deletion even after save acknowledgement', async () => {
	const h = harness();
	h.services.saveLibrary = async () => ({ revision: 1 });
	await assert.rejects(runLegacyNoteMigration(h.services, h.request), /could not be verified/);
	assert.equal(h.notes.length, 1);
	assert.ok(!h.events.includes('delete'));
});

test('an edit after saving the concept is retained in its original row', async () => {
	const h = harness();
	const save = h.services.saveLibrary;
	h.services.saveLibrary = async (state) => {
		const saved = await save(state);
		h.notes[0].content = '<p>A newer edit</p>';
		h.notes[0].updated_at = '2026-09-24T01:00:00.000Z';
		return saved;
	};
	const result = await runLegacyNoteMigration(h.services, h.request);
	assert.equal(result.deleted, 0);
	assert.deepEqual(result.retained, ['note-1']);
	assert.equal(h.notes[0].content, '<p>A newer edit</p>');
	assert.equal(h.library.concepts[0].notes['what-it-does'], 'Original note');
});

test('a retry after cleanup failure reuses the verified concept without another library save', async () => {
	const state = planLegacyNoteMigration([note()], emptyLibrary()).state;
	state.revision = 1;
	const h = harness([note()], state);
	const result = await runLegacyNoteMigration(h.services, h.request);
	assert.equal(result.added, 0);
	assert.equal(result.alreadyPresent, 1);
	assert.equal(result.deleted, 1);
	assert.ok(!h.events.includes('save'));
});
