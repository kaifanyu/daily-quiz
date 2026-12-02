import assert from 'node:assert/strict';
import test from 'node:test';
import { ManualSave } from '../src/lib/manual-save.ts';
import { emptyLibrary, emptyNotes, normalizeLibrary } from '../src/lib/labbook/model.ts';
import { mergeManualLibrary, sameLibrary, saveManualLibrary } from '../src/lib/labbook/manual.ts';
import { emptyBlogDocument } from '../src/lib/blogs/model.ts';
import { applyChanges } from '../src/lib/blogs/sync-model.ts';
import { saveManualBlog } from '../src/lib/blogs/manual.ts';

const library = () => ({
	...emptyLibrary(),
	papers: [
		{
			id: 'paper-1',
			title: 'Original paper',
			authors: '',
			year: '',
			tags: [],
			url: '',
			addedAt: '2026-10-02',
			updatedAt: '2026-10-02',
			scratchpad: '',
			notes: { ...emptyNotes(), 'what-it-does': 'Original text' }
		}
	]
});
const note = (value) => value.papers[0].notes['what-it-does'];
const write = (value, text) => {
	value.papers[0].notes['what-it-does'] = text;
};
const gate = () => {
	let resolve;
	const promise = new Promise((done) => (resolve = done));
	return { promise, resolve };
};
const turn = () => new Promise((resolve) => setImmediate(resolve));
function fixture(t, commit, cached, options = {}) {
	let state = library();
	const writes = [],
		statuses = [];
	const client = new ManualSave({
		scope: 'library',
		...options,
		initial: structuredClone(state),
		getState: () => structuredClone(state),
		onChange: (next) => (state = next),
		onStatus: (status, message) => statuses.push({ status, message }),
		validate: (raw) => normalizeLibrary(raw).state,
		equal: sameLibrary,
		merge: mergeManualLibrary,
		commit,
		storage: {
			open: async () => cached,
			write: async (value) => writes.push(structuredClone(value)),
			clear: async () => {}
		}
	});
	t.after(() => client.stop());
	return {
		client,
		writes,
		statuses,
		get state() {
			return state;
		},
		edit(text) {
			write(state, text);
			client.changed();
		}
	};
}

test('typing and local persistence never initiate a server save', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	let requests = 0;
	const f = fixture(t, async () => {
		requests++;
		throw new Error('Must not run');
	});
	await f.client.open();
	f.edit('Only in this browser');
	t.mock.timers.tick(60000);
	await f.client.cache();
	assert.equal(requests, 0);
	assert.equal(note(f.writes.at(-1).state), 'Only in this browser');
	assert.equal(f.statuses.at(-1).status, 'unsaved');
});

const FIVE_MINUTES = 5 * 60 * 1000;
const autosaveFixture = (t, commit, cached) =>
	fixture(t, commit, cached, { autosaveIntervalMs: FIVE_MINUTES });

test('autosave skips clean notebooks and saves current progress every five minutes', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
	const submitted = [];
	const f = autosaveFixture(t, async (base, desired) => {
		submitted.push(structuredClone(desired));
		return { ...desired, revision: base.revision + 1 };
	});
	await f.client.open();
	t.mock.timers.tick(FIVE_MINUTES);
	await turn();
	assert.equal(submitted.length, 0);
	f.edit('First draft');
	t.mock.timers.tick(FIVE_MINUTES - 1);
	await turn();
	assert.equal(submitted.length, 0);
	f.edit('Still typing right before autosave');
	t.mock.timers.tick(1);
	await turn();
	assert.equal(submitted.length, 1);
	assert.equal(note(submitted[0]), 'Still typing right before autosave');
	assert.equal(f.client.dirty, false);
	assert.equal(f.statuses.at(-1).status, 'saved');
	t.mock.timers.tick(FIVE_MINUTES);
	await turn();
	assert.equal(submitted.length, 1, 'An unchanged notebook is not saved again');
});

test('autosave and explicit saves do not overlap or discard typing during a request', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
	const pending = gate();
	const submitted = [];
	const f = autosaveFixture(t, async (base, desired) => {
		submitted.push(structuredClone(desired));
		await pending.promise;
		return { ...desired, revision: base.revision + 1 };
	});
	await f.client.open();
	f.edit('Autosaved snapshot');
	t.mock.timers.tick(FIVE_MINUTES);
	f.edit('More writing during autosave');
	assert.equal(await f.client.save(), false);
	t.mock.timers.tick(FIVE_MINUTES);
	assert.equal(submitted.length, 1);
	pending.resolve();
	await turn();
	assert.equal(note(f.state), 'More writing during autosave');
	assert.equal(f.client.dirty, true);
	t.mock.timers.tick(FIVE_MINUTES);
	await turn();
	assert.equal(submitted.length, 2);
	assert.equal(note(submitted[1]), 'More writing during autosave');
	assert.equal(f.client.dirty, false);
});

test('failed autosaves retain the draft and retry at the next five-minute interval', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
	let requests = 0;
	const f = autosaveFixture(t, async (base, desired) => {
		if (++requests === 1) throw new Error('Connection unavailable');
		return { ...desired, revision: base.revision + 1 };
	});
	await f.client.open();
	f.edit('Keep this progress');
	t.mock.timers.tick(FIVE_MINUTES);
	await turn();
	assert.equal(f.statuses.at(-1).status, 'error');
	assert.equal(note(f.writes.at(-1).state), 'Keep this progress');
	t.mock.timers.tick(FIVE_MINUTES - 1);
	await turn();
	assert.equal(requests, 1);
	t.mock.timers.tick(1);
	await turn();
	assert.equal(requests, 2);
	assert.equal(note(f.state), 'Keep this progress');
	assert.equal(f.client.dirty, false);
});

test('leaving the notebook stops autosave and caches any remaining edits', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
	let requests = 0;
	const f = autosaveFixture(t, async (_base, desired) => {
		requests++;
		return desired;
	});
	await f.client.open();
	f.edit('Leave this in the browser draft');
	f.client.stop();
	t.mock.timers.tick(FIVE_MINUTES * 3);
	await turn();
	assert.equal(requests, 0);
	assert.equal(note(f.writes.at(-1).state), 'Leave this in the browser draft');
});

test('restored drafts are included in the next autosave', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
	const base = library(),
		state = library();
	write(state, 'Recovered progress');
	const submitted = [];
	const f = autosaveFixture(
		t,
		async (base, desired) => {
			submitted.push(desired);
			return { ...desired, revision: base.revision + 1 };
		},
		{ base, state }
	);
	await f.client.open();
	assert.equal(submitted.length, 0);
	t.mock.timers.tick(FIVE_MINUTES);
	await turn();
	assert.equal(note(submitted[0]), 'Recovered progress');
});

test('typing before draft restoration finishes still starts autosave with the new text', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
	const pending = gate();
	const submitted = [];
	const f = autosaveFixture(
		t,
		async (base, desired) => {
			submitted.push(desired);
			return { ...desired, revision: base.revision + 1 };
		},
		pending.promise
	);
	const opening = f.client.open();
	f.edit('Started writing immediately');
	pending.resolve(undefined);
	await opening;
	t.mock.timers.tick(FIVE_MINUTES);
	await turn();
	assert.equal(note(submitted[0]), 'Started writing immediately');
});

test('closing before draft restoration finishes does not start an autosave timer', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
	const pending = gate();
	let requests = 0;
	const f = autosaveFixture(
		t,
		async (_base, desired) => {
			requests++;
			return desired;
		},
		pending.promise
	);
	const opening = f.client.open();
	f.edit('Leaving while loading');
	f.client.stop();
	pending.resolve(undefined);
	await opening;
	t.mock.timers.tick(FIVE_MINUTES * 2);
	await turn();
	assert.equal(requests, 0);
});

test('one click saves its snapshot; newer typing waits for the next click', async (t) => {
	const pending = gate();
	const submitted = [];
	const f = fixture(t, async (base, desired) => {
		submitted.push(structuredClone(desired));
		await pending.promise;
		return { ...desired, revision: base.revision + 1 };
	});
	await f.client.open();
	f.edit('Clicked Save for this');
	const saving = f.client.save();
	f.edit('Typed more during the request');
	assert.equal(await f.client.save(), false, 'A double click cannot create a second request');
	pending.resolve();
	assert.equal(await saving, false);
	assert.equal(submitted.length, 1);
	assert.equal(note(submitted[0]), 'Clicked Save for this');
	assert.equal(note(f.state), 'Typed more during the request');
	assert.equal(f.client.dirty, true);
	assert.equal(await f.client.save(), true);
	assert.equal(submitted.length, 2);
});

test('failed Save retains text and does not retry until another click', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	let requests = 0;
	const f = fixture(t, async (_base, desired) => {
		if (++requests === 1) throw new Error('Not saved. Your edits are still in this browser.');
		return { ...desired, revision: 1 };
	});
	await f.client.open();
	f.edit('Preserved after failure');
	assert.equal(await f.client.save(), false);
	t.mock.timers.tick(120000);
	await turn();
	assert.equal(requests, 1);
	assert.equal(note(f.state), 'Preserved after failure');
	assert.equal(note(f.writes.at(-1).state), 'Preserved after failure');
	assert.equal(await f.client.save(), true);
	assert.equal(requests, 2);
});

test('a late save response cannot update a draft after leaving the editor', async (t) => {
	const pending = gate();
	const f = fixture(t, async (base, desired) => {
		await pending.promise;
		return { ...desired, revision: base.revision + 1 };
	});
	await f.client.open();
	f.edit('Clicked Save');
	const saving = f.client.save();
	f.edit('More writing before navigating away');
	f.client.stop();
	await turn();
	const writesBeforeResponse = f.writes.length;
	pending.resolve();
	await saving;
	assert.equal(f.writes.length, writesBeforeResponse);
	assert.equal(note(f.writes.at(-1).state), 'More writing before navigating away');
	assert.equal(note(f.state), 'More writing before navigating away');
});

test('a local draft restores into the same note without network writes or imported copies', async (t) => {
	const base = library(),
		state = library();
	write(state, 'Local draft');
	let requests = 0;
	const f = fixture(
		t,
		async (_base, desired) => {
			requests++;
			return { ...desired, revision: 1 };
		},
		{ base, state }
	);
	await f.client.open();
	assert.equal(note(f.state), 'Local draft');
	assert.equal(f.state.papers.length, 1);
	assert.equal(f.state.papers[0].id, 'paper-1');
	assert.equal(f.client.dirty, true);
	assert.equal(requests, 0);
	assert.equal(await f.client.save(), true);
});

test('stale manual library saves rebase on the latest revision and preserve unrelated notes', async () => {
	const base = library(),
		local = library(),
		remote = library();
	write(local, 'My explicit save');
	remote.revision = 4;
	remote.papers[0].notes.results = 'Results from the other tab';
	remote.papers.push({
		...structuredClone(remote.papers[0]),
		id: 'paper-2',
		title: 'Added elsewhere'
	});
	let current = remote;
	const calls = [];
	const saved = await saveManualLibrary(base, local, async (_url, options) => {
		calls.push(options.method ?? 'GET');
		if (!options.method) return Response.json(current);
		const value = JSON.parse(options.body);
		if (value.revision !== current.revision) return Response.json({}, { status: 409 });
		current = { ...value, revision: value.revision + 1 };
		return Response.json({ revision: current.revision });
	});
	assert.deepEqual(calls, ['PUT', 'GET', 'PUT']);
	assert.equal(note(saved), 'My explicit save');
	assert.equal(saved.papers[0].notes.results, 'Results from the other tab');
	assert.equal(saved.papers.length, 2);
	assert.equal(saved.revision, 5);
});

test('retrying a lost library acknowledgement recognizes the committed document', async () => {
	const base = library(),
		desired = library();
	write(desired, 'Already saved');
	const current = { ...structuredClone(desired), revision: 1 };
	let writes = 0;
	const saved = await saveManualLibrary(base, desired, async (_url, options) => {
		if (!options.method) return Response.json(current);
		writes++;
		return Response.json({}, { status: 409 });
	});
	assert.equal(writes, 1);
	assert.deepEqual(saved, current);
});

test('HTML library save failures are readable and do not trigger automatic retries', async () => {
	let requests = 0;
	await assert.rejects(
		saveManualLibrary(library(), library(), async () => {
			requests++;
			return new Response('<!DOCTYPE html>', { status: 503 });
		}),
		/Not saved.*still in this browser/
	);
	assert.equal(requests, 1);
});

test('a blog manual Save sends a text delta and rebases once without conflict-copy prompts', async () => {
	const base = {
		id: 'post-1',
		title: 'Post',
		category: 'General',
		pinned: false,
		updated_at: '2026-10-02T00:00:00.000Z',
		document: {
			...emptyBlogDocument(),
			markdown: 'Old text',
			attachments: {
				image: {
					name: 'image.png',
					mime: 'image/png',
					data: 'data:image/png;base64,' + 'AAAA'.repeat(250000)
				}
			}
		}
	};
	const desired = structuredClone(base);
	desired.document.markdown = 'My text';
	let remote = {
		...structuredClone(base),
		title: 'Title from another tab',
		updated_at: '2026-10-02T00:00:01.000Z'
	};
	const bodies = [];
	const saved = await saveManualBlog(base, desired, async (_url, options) => {
		if (!options.method) return Response.json(remote);
		assert.ok(options.body.length < 300, 'Unchanged images must not be sent');
		const body = JSON.parse(options.body);
		bodies.push(body);
		if (body.expected_updated_at !== remote.updated_at) return Response.json({}, { status: 409 });
		remote = { ...applyChanges(remote, body.changes), updated_at: '2026-10-02T00:00:02.000Z' };
		return Response.json({ id: remote.id, updated_at: remote.updated_at });
	});
	assert.equal(bodies.length, 2);
	assert.equal(saved.document.markdown, 'My text');
	assert.equal(saved.title, 'Title from another tab');
	assert.deepEqual(saved.document.attachments, base.document.attachments);
});

test('deleting a note locally does not discard another tab’s new note or referenced image', () => {
	const base = library(),
		local = library(),
		remote = library();
	local.papers = [];
	remote.papers.push({ ...structuredClone(remote.papers[0]), id: 'paper-2' });
	const merged = mergeManualLibrary(base, local, remote);
	assert.deepEqual(
		merged.papers.map((p) => p.id),
		['paper-2']
	);
});
