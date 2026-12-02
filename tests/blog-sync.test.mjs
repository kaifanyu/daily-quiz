import assert from 'node:assert/strict';
import test from 'node:test';
import { createBlogSync } from '../src/lib/blogs/sync.ts';
import { mergeBlogSnapshots } from '../src/lib/blogs/merge.ts';
import { applyChanges, attachmentDigest, changesAreApplied } from '../src/lib/blogs/sync-model.ts';
import { emptyBlogDocument } from '../src/lib/blogs/model.ts';

function snapshot(markdown = 'First paragraph.\n\nLast paragraph.') {
	return {
		id: 'post-1',
		title: 'A post',
		category: 'Research',
		pinned: false,
		updated_at: '2026-09-28T12:00:00.000Z',
		document: { ...emptyBlogDocument(), markdown }
	};
}

function gate() {
	let resolve;
	const promise = new Promise((done) => (resolve = done));
	return { promise, resolve };
}

function abortable(promise, signal) {
	return new Promise((resolve, reject) => {
		const abort = () => reject(new DOMException('Aborted', 'AbortError'));
		if (signal.aborted) return abort();
		signal.addEventListener('abort', abort, { once: true });
		promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
	});
}

async function until(predicate) {
	const deadline = Date.now() + 2000;
	while (!predicate()) {
		assert.ok(Date.now() < deadline, 'Timed out waiting for the expected sync state');
		await new Promise((resolve) => setTimeout(resolve, 2));
	}
}

function fakeServer(initial = snapshot()) {
	let current = structuredClone(initial);
	let revision = 0;
	const calls = [];
	const server = {
		calls,
		hook: undefined,
		get current() {
			return structuredClone(current);
		},
		change(changes) {
			current = applyChanges(current, changes);
			current.updated_at = new Date(
				Date.parse(initial.updated_at) + ++revision * 1000
			).toISOString();
			return server.current;
		},
		replace(next) {
			current = structuredClone(next);
			return server.change({});
		},
		commit(body) {
			if (body.expected_updated_at !== current.updated_at) {
				return changesAreApplied(current, body.changes)
					? Response.json({ id: current.id, updated_at: current.updated_at, refresh: true })
					: Response.json({ message: 'Changed in another view.' }, { status: 409 });
			}
			server.change(body.changes);
			return Response.json({ id: current.id, updated_at: current.updated_at });
		},
		async fetch(url, init) {
			const call = {
				url,
				method: init?.method ?? 'GET',
				body: init?.body ? JSON.parse(init.body) : undefined
			};
			calls.push(call);
			const intercepted = await server.hook?.(call, init);
			if (intercepted) return intercepted;
			if (call.method === 'PATCH') return server.commit(call.body);
			const since = new URL(url, 'https://example.test').searchParams.get('since');
			return since === current.updated_at
				? new Response(null, { status: 304 })
				: Response.json(server.current);
		}
	};
	return server;
}

function editor(t, server, options = {}) {
	const states = [];
	const remotes = [];
	const saved = [];
	const sync = createBlogSync({
		initial: server.current,
		fetch: server.fetch,
		onState: (state) => states.push(structuredClone(state)),
		onRemote: (remote) => remotes.push(structuredClone(remote)),
		onSaved: (revision) => saved.push(revision),
		debounceMs: 60_000,
		retryMs: 60_000,
		timeoutMs: 1000,
		...options
	});
	t.after(() => sync.stop());
	return { sync, states, remotes, saved };
}

test('a slow save does not replace typing made while its request is in flight', async (t) => {
	const server = fakeServer();
	const firstRequest = gate();
	let first = true;
	server.hook = async (call, init) => {
		if (call.method === 'PATCH' && first) {
			first = false;
			await abortable(firstRequest.promise, init.signal);
		}
	};
	const { sync, saved } = editor(t, server);
	sync.update(applyChanges(sync.getState().local, { markdown: 'First draft' }));
	const saving = sync.flush();
	await until(() => server.calls.length === 1);
	sync.update(applyChanges(sync.getState().local, { markdown: 'First draft, with newer typing' }));
	assert.equal(sync.getState().local.document.markdown, 'First draft, with newer typing');
	firstRequest.resolve();
	assert.equal(await saving, true);
	assert.equal(server.current.document.markdown, 'First draft, with newer typing');
	assert.equal(sync.getState().local.document.markdown, server.current.document.markdown);
	assert.equal(sync.getState().status, 'saved');
	assert.equal(sync.getState().pending, false);
	const patches = server.calls.filter((call) => call.method === 'PATCH');
	assert.equal(patches.length, 2);
	assert.equal(patches[1].body.expected_updated_at, saved[0]);
});

test('a committed save with a lost acknowledgment retries the exact batch then refreshes concurrent fields', async (t) => {
	const server = fakeServer();
	let loseFirstAck = true;
	server.hook = async (call) => {
		if (call.method === 'PATCH' && loseFirstAck) {
			loseFirstAck = false;
			server.commit(call.body);
			throw new TypeError('Connection closed before the response arrived');
		}
	};
	const { sync } = editor(t, server);
	sync.update(applyChanges(sync.getState().local, { markdown: 'Committed draft' }));
	assert.equal(await sync.flush(), false);
	assert.equal(sync.getState().status, 'error');
	server.change({ category: 'Changed in another tab', author: 'Remote author' });
	sync.update(
		applyChanges(sync.getState().local, { markdown: 'Committed draft with newer typing' })
	);
	assert.equal(await sync.flush(), true);
	const patches = server.calls.filter((call) => call.method === 'PATCH');
	assert.equal(patches.length, 3);
	assert.deepEqual(patches[1].body, patches[0].body);
	assert.equal(server.current.document.markdown, 'Committed draft with newer typing');
	assert.equal(sync.getState().local.category, 'Changed in another tab');
	assert.equal(sync.getState().local.document.author, 'Remote author');
	assert.deepEqual(sync.getState().local, server.current);
	assert.equal(sync.getState().pending, false);
	assert.ok(server.calls.some((call) => call.method === 'GET' && !call.url.includes('?since=')));
});

test('network timeouts abort a hung request and retry automatically without another keystroke', async (t) => {
	const server = fakeServer();
	let hangFirst = true;
	let firstSignal;
	server.hook = async (call, init) => {
		if (call.method === 'PATCH' && hangFirst) {
			hangFirst = false;
			firstSignal = init.signal;
			await abortable(new Promise(() => {}), init.signal);
		}
	};
	const { sync, states } = editor(t, server, { retryMs: 5, timeoutMs: 15 });
	sync.update(applyChanges(sync.getState().local, { markdown: 'Must survive a timeout' }));
	assert.equal(await sync.flush(), false);
	assert.equal(firstSignal.aborted, true);
	await until(() => sync.getState().status === 'saved');
	assert.equal(server.current.document.markdown, 'Must survive a timeout');
	assert.ok(states.some((state) => state.status === 'error' && state.pending));
	assert.equal(server.calls.filter((call) => call.method === 'PATCH').length, 2);
});

test('a 409 safely merges disjoint edits and retries against the fetched server revision', async (t) => {
	const server = fakeServer();
	const { sync, remotes } = editor(t, server);
	sync.update(
		applyChanges(sync.getState().local, { markdown: 'Edited first paragraph.\n\nLast paragraph.' })
	);
	const remote = server.change({ markdown: 'First paragraph.\n\nEdited last paragraph.' });
	assert.equal(await sync.flush(), true);
	assert.equal(
		server.current.document.markdown,
		'Edited first paragraph.\n\nEdited last paragraph.'
	);
	const patches = server.calls.filter((call) => call.method === 'PATCH');
	assert.equal(patches.length, 2);
	assert.equal(patches[1].body.expected_updated_at, remote.updated_at);
	assert.equal(remotes.at(-1).document.markdown, server.current.document.markdown);
	assert.equal(sync.getState().pending, false);
});

test('conflicts retain both versions, continue accepting typing, and resolve without discarding safe edits', async (t) => {
	const server = fakeServer(snapshot('Intro.\n\nShared paragraph.\n\nEnd.'));
	const { sync } = editor(t, server);
	sync.update(applyChanges(sync.getState().local, { markdown: 'Intro.\n\nMy paragraph.\n\nEnd.' }));
	server.change({ markdown: 'Intro.\n\nTheir paragraph.\n\nRemote ending.' });
	assert.equal(await sync.flush(), false);
	assert.equal(sync.getState().status, 'conflict');
	assert.deepEqual(sync.getState().conflicts, ['markdown']);
	assert.equal(sync.getState().local.document.markdown, 'Intro.\n\nMy paragraph.\n\nEnd.');
	assert.equal(
		sync.getState().remote.document.markdown,
		'Intro.\n\nTheir paragraph.\n\nRemote ending.'
	);
	sync.update(
		applyChanges(sync.getState().local, { markdown: 'New intro.\n\nMy paragraph.\n\nEnd.' })
	);
	assert.equal(sync.getState().status, 'conflict');
	const state = sync.getState();
	const resolved = mergeBlogSnapshots(state.base, state.local, state.remote, { prefer: 'local' });
	sync.resolve(resolved.snapshot);
	assert.equal(await sync.flush(), true);
	assert.equal(server.current.document.markdown, 'New intro.\n\nMy paragraph.\n\nRemote ending.');
	assert.equal(sync.getState().remote, undefined);
	assert.deepEqual(sync.getState().conflicts, []);
});

test('stop aborts the active request and prevents retries or late state callbacks', async (t) => {
	const server = fakeServer();
	let signal;
	server.hook = async (_call, init) => {
		signal = init.signal;
		await abortable(new Promise(() => {}), init.signal);
	};
	const { sync, states } = editor(t, server, { retryMs: 5 });
	sync.update(applyChanges(sync.getState().local, { markdown: 'Pending edit' }));
	const saving = sync.flush();
	await until(() => !!signal);
	const eventsBeforeStop = states.length;
	sync.stop();
	assert.equal(await saving, false);
	assert.equal(signal.aborted, true);
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.equal(states.length, eventsBeforeStop);
	assert.equal(server.calls.length, 1);
	assert.equal(server.current.document.markdown, snapshot().document.markdown);
});

test('clean polling uses conditional reads, applies newer server content, and never writes it back', async (t) => {
	const server = fakeServer();
	const { sync, remotes } = editor(t, server);
	await sync.refresh();
	assert.match(server.calls[0].url, /\?since=/);
	assert.equal(remotes.length, 0);
	server.change({ markdown: 'Another view saved this.', title: 'Remote title' });
	await sync.refresh();
	assert.deepEqual(sync.getState().local, server.current);
	assert.equal(remotes.length, 1);
	assert.equal(sync.getState().status, 'saved');
	assert.equal(await sync.flush(), true);
	assert.equal(server.calls.filter((call) => call.method === 'PATCH').length, 0);
});

test('a slow background read incorporates typing that starts during the request', async (t) => {
	const server = fakeServer();
	const readGate = gate();
	server.hook = async (call, init) => {
		if (call.method === 'GET') await abortable(readGate.promise, init.signal);
	};
	const { sync } = editor(t, server);
	server.change({ author: 'Remote author' });
	const reading = sync.refresh();
	await until(() => server.calls.length === 1);
	sync.update(applyChanges(sync.getState().local, { markdown: 'Typing during the poll.' }));
	const saving = sync.flush();
	readGate.resolve();
	await reading;
	assert.equal(await saving, true);
	assert.equal(server.current.document.markdown, 'Typing during the poll.');
	assert.equal(server.current.document.author, 'Remote author');
});

test('background read failures do not mislabel an already saved draft as unsaved', async (t) => {
	const server = fakeServer();
	server.hook = async () => {
		throw new TypeError('Offline');
	};
	const { sync, states } = editor(t, server, { retryMs: 5 });
	await sync.refresh();
	assert.equal(sync.getState().status, 'saved');
	assert.equal(sync.getState().pending, false);
	assert.equal(states.length, 0);
});

test('recovered drafts merge against their actual old baseline, preserving newer server edits', async (t) => {
	const initial = snapshot();
	const draft = applyChanges(initial, {
		markdown: 'Recovered first paragraph.\n\nLast paragraph.'
	});
	const server = fakeServer(initial);
	server.change({ markdown: 'First paragraph.\n\nRemote last paragraph.' });
	const { sync } = editor(t, server);
	assert.equal(sync.restore(draft, initial), true);
	assert.equal(
		sync.getState().local.document.markdown,
		'Recovered first paragraph.\n\nRemote last paragraph.'
	);
	assert.equal(await sync.flush(), true);
	assert.equal(server.current.document.markdown, sync.getState().local.document.markdown);
});

test('ordinary edits send compact field deltas without resending unchanged embedded drawings', async (t) => {
	const initial = snapshot('![Diagram](attachment:drawing)\n\nCaption.');
	initial.document.attachments.drawing = {
		name: 'drawing.png',
		mime: 'image/png',
		data: `data:image/png;base64,${'a'.repeat(2_000_000)}`
	};
	const server = fakeServer(initial);
	const { sync } = editor(t, server);
	sync.update(
		applyChanges(sync.getState().local, {
			markdown: 'Caption first.\n\n![Diagram](attachment:drawing)'
		})
	);
	assert.equal(await sync.flush(), true);
	assert.deepEqual(Object.keys(server.calls[0].body.changes), ['markdown']);
	assert.ok(JSON.stringify(server.calls[0].body).length < 300);
	assert.equal(
		server.current.document.attachments.drawing.data,
		initial.document.attachments.drawing.data
	);
});

test('two open editors can save simultaneously and converge without overwriting independent edits', async (t) => {
	const server = fakeServer();
	const left = editor(t, server).sync;
	const right = editor(t, server).sync;
	left.update(
		applyChanges(left.getState().local, { markdown: 'Left first paragraph.\n\nLast paragraph.' })
	);
	right.update(
		applyChanges(right.getState().local, { markdown: 'First paragraph.\n\nRight last paragraph.' })
	);
	assert.deepEqual(await Promise.all([left.flush(), right.flush()]), [true, true]);
	await Promise.all([left.refresh(), right.refresh()]);
	assert.equal(server.current.document.markdown, 'Left first paragraph.\n\nRight last paragraph.');
	assert.deepEqual(left.getState().local, server.current);
	assert.deepEqual(right.getState().local, server.current);
	assert.equal(left.getState().pending, false);
	assert.equal(right.getState().pending, false);
});

test('a stalled acknowledgment body times out instead of locking subsequent saves', async (t) => {
	const server = fakeServer();
	let first = true;
	server.hook = async (call, init) => {
		if (call.method === 'PATCH' && first) {
			first = false;
			server.commit(call.body);
			return {
				status: 200,
				ok: true,
				json: () => abortable(new Promise(() => {}), init.signal)
			};
		}
	};
	const { sync } = editor(t, server, { retryMs: 5, timeoutMs: 15 });
	sync.update(
		applyChanges(sync.getState().local, { markdown: 'Saved despite a stalled response body.' })
	);
	assert.equal(await sync.flush(), false);
	await until(() => sync.getState().status === 'saved');
	assert.equal(server.current.document.markdown, 'Saved despite a stalled response body.');
	assert.equal(sync.getState().pending, false);
});

test('expired sign-in preserves the draft and allows a manual retry after authentication', async (t) => {
	const server = fakeServer();
	server.hook = async () => Response.json({ message: 'Unauthenticated' }, { status: 401 });
	const { sync } = editor(t, server, { retryMs: 5 });
	sync.update(
		applyChanges(sync.getState().local, { markdown: 'An unsaved draft during sign-in expiry.' })
	);
	assert.equal(await sync.flush(), false);
	assert.equal(sync.getState().status, 'error');
	assert.match(sync.getState().message, /sign-in expired/i);
	assert.equal(sync.getState().pending, true);
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.equal(server.calls.length, 1);
	server.hook = undefined;
	assert.equal(await sync.flush(), true);
	assert.equal(server.current.document.markdown, 'An unsaved draft during sign-in expiry.');
});

test('whitespace and blank metadata normalize before save and do not conflict with a later remote title', async (t) => {
	for (const [typedTitle, expectedTitle] of [
		[' Title ', 'Title'],
		['   ', 'Untitled post']
	]) {
		const server = fakeServer();
		const { sync } = editor(t, server);
		sync.update({ ...sync.getState().local, title: typedTitle, category: '   ' });
		assert.equal(sync.getState().local.title, expectedTitle);
		assert.equal(sync.getState().local.category, 'General');
		assert.equal(await sync.flush(), true);
		assert.equal(server.current.title, expectedTitle);
		assert.equal(server.current.category, 'General');
		server.change({ title: 'Another view renamed the post' });
		await sync.refresh();
		assert.equal(sync.getState().status, 'saved');
		assert.deepEqual(sync.getState().conflicts, []);
		assert.equal(sync.getState().local.title, 'Another view renamed the post');
	}
});

function withDrawing() {
	const initial = snapshot('![Drawing](attachment:drawing)\n\nA caption.');
	initial.document.attachments.drawing = {
		name: 'drawing.png',
		mime: 'image/png',
		data: `data:image/png;base64,${'a'.repeat(2_000_000)}`
	};
	return initial;
}

function compactReads(server, readGate) {
	const responses = [];
	server.hook = async (call, init) => {
		if (call.method !== 'GET') return;
		const current = server.current;
		const query = new URL(call.url, 'https://example.test').searchParams;
		const digest = query.get('attachments_digest');
		assert.match(digest, /^[a-f0-9]{64}$/);
		const same = digest === (await attachmentDigest(current.document.attachments));
		const payload = same
			? {
					...current,
					document: { ...current.document, attachments: {} },
					attachments_unchanged: true
				}
			: current;
		responses.push(payload);
		if (readGate) await abortable(readGate.promise, init.signal);
		return Response.json(payload);
	};
	return responses;
}

test('compact changed reads hydrate unchanged drawing bytes from the exact cached attachment map', async (t) => {
	const initial = withDrawing();
	const server = fakeServer(initial);
	const responses = compactReads(server);
	const { sync } = editor(t, server);
	server.change({ markdown: 'An updated caption.\n\n![Drawing](attachment:drawing)' });
	await sync.refresh();
	assert.equal(responses[0].attachments_unchanged, true);
	assert.ok(JSON.stringify(responses[0]).length < 500);
	assert.equal(sync.getState().status, 'saved');
	assert.equal(sync.getState().local.document.markdown, server.current.document.markdown);
	assert.equal(
		sync.getState().local.document.attachments.drawing.data,
		initial.document.attachments.drawing.data
	);
	assert.equal(await sync.flush(), true);
	assert.equal(server.calls.filter((call) => call.method === 'PATCH').length, 0);
});

test('an image added while a compact read is pending remains a local addition that must upload', async (t) => {
	const server = fakeServer(withDrawing());
	const readGate = gate();
	const responses = compactReads(server, readGate);
	const { sync } = editor(t, server);
	server.change({ author: 'Remote author' });
	const reading = sync.refresh();
	await until(() => responses.length === 1);
	const newImage = {
		name: 'new.png',
		mime: 'image/png',
		data: 'data:image/png;base64,aW1hZ2U='
	};
	sync.update(
		applyChanges(sync.getState().local, {
			markdown: '![Drawing](attachment:drawing)\n\n![New](attachment:new)',
			attachments: { new: newImage }
		})
	);
	readGate.resolve();
	await reading;
	assert.equal(sync.getState().base.document.attachments.new, undefined);
	assert.deepEqual(sync.getState().local.document.attachments.new, newImage);
	assert.equal(await sync.flush(), true);
	const patch = server.calls.find((call) => call.method === 'PATCH');
	assert.deepEqual(patch.body.changes.attachments, { new: newImage });
	assert.deepEqual(server.current.document.attachments.new, newImage);
	assert.equal(server.current.document.author, 'Remote author');
});

test('clean readers accept a full map when legacy image bytes change under the same ID', async (t) => {
	const initial = withDrawing();
	const server = fakeServer(initial);
	const responses = compactReads(server);
	const { sync } = editor(t, server);
	const replacement = server.current;
	replacement.document.attachments.drawing = {
		...replacement.document.attachments.drawing,
		data: 'data:image/png;base64,bmV3LWltYWdl'
	};
	server.replace(replacement);
	await sync.refresh();
	assert.equal(responses[0].attachments_unchanged, undefined);
	assert.deepEqual(
		sync.getState().local.document.attachments.drawing,
		replacement.document.attachments.drawing
	);
	assert.equal(sync.getState().status, 'saved');
	assert.equal(sync.getState().pending, false);
	assert.equal(await sync.flush(), true);
	assert.equal(server.calls.filter((call) => call.method === 'PATCH').length, 0);
});

test('clean readers adopt legacy image removals without uploading stale cached images again', async (t) => {
	const server = fakeServer(withDrawing());
	const responses = compactReads(server);
	const { sync } = editor(t, server);
	const replacement = server.current;
	replacement.document.markdown = 'The drawing was removed.';
	replacement.document.attachments = {};
	server.replace(replacement);
	await sync.refresh();
	assert.equal(responses[0].attachments_unchanged, undefined);
	assert.deepEqual(sync.getState().local.document.attachments, {});
	assert.equal(sync.getState().status, 'saved');
	assert.equal(await sync.flush(), true);
	assert.equal(server.calls.filter((call) => call.method === 'PATCH').length, 0);
});
