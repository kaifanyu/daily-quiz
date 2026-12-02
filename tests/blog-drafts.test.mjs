import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import test from 'node:test';
import { chromium } from '@playwright/test';
import ts from 'typescript';

test('browser draft recovery isolates editors and survives interrupted writes', async (t) => {
	const source = await readFile(
		new URL('../src/lib/components/blogs/drafts.ts', import.meta.url),
		'utf8'
	);
	const script = ts.transpileModule(source, {
		compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 }
	}).outputText;
	const server = createServer((request, response) => {
		const isModule = request.url.startsWith('/drafts.js');
		response.setHeader('content-type', isModule ? 'text/javascript' : 'text/html');
		response.end(isModule ? script : '<!doctype html><title>Draft recovery</title>');
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	const browser = await chromium.launch();
	t.after(async () => {
		await browser.close();
		await new Promise((resolve) => server.close(resolve));
	});
	const context = await browser.newContext();
	const page = await context.newPage();
	await page.goto(`http://127.0.0.1:${server.address().port}`);
	await page.evaluate(async () => {
		window.openedDatabases = [];
		const open = indexedDB.open.bind(indexedDB);
		indexedDB.open = (...args) => {
			const request = open(...args);
			request.addEventListener('success', () => window.openedDatabases.push(request.result));
			return request;
		};
		window.drafts = await import('/drafts.js');
		window.documentContent = (markdown, attachments = {}) =>
			JSON.stringify({
				format: 'labbook-blog',
				version: 1,
				markdown,
				description: '',
				author: '',
				attachments
			});
		window.image = {
			name: 'drawing.png',
			mime: 'image/png',
			data: `data:image/png;base64,${'a'.repeat(100_000)}`
		};
		window.makeDraft = (
			id,
			writerId,
			content = 'Original',
			updatedAt = '2026-09-28T01:00:00.000Z'
		) => ({
			id,
			writerId,
			content,
			updatedAt,
			title: 'Title',
			category: 'General',
			pinned: false,
			baseUpdatedAt: '2026-09-28T00:00:00.000Z'
		});
	});

	await t.test('two writers and a legacy backup coexist; deletion is scoped', async () => {
		const result = await page.evaluate(async () => {
			const { writeDraft, readDrafts, deleteDraft, writeEmergencyDraft } = window.drafts;
			for (const writer of [undefined, 'first', 'second']) {
				const draft = window.makeDraft('shared-post', writer, writer || 'legacy');
				writeEmergencyDraft(draft);
				await writeDraft(draft);
			}
			await writeDraft(window.makeDraft('different-post', 'first', 'Other post'));
			const before = await readDrafts('shared-post');
			await deleteDraft('shared-post', 'first');
			const afterFirst = await readDrafts('shared-post');
			await deleteDraft('shared-post');
			return {
				before,
				afterFirst,
				afterLegacy: await readDrafts('shared-post'),
				other: await readDrafts('different-post')
			};
		});
		assert.deepEqual(result.before.map((draft) => draft.content).sort(), [
			'first',
			'legacy',
			'second'
		]);
		assert.deepEqual(result.afterFirst.map((draft) => draft.content).sort(), ['legacy', 'second']);
		assert.deepEqual(
			result.afterLegacy.map((draft) => draft.content),
			['second']
		);
		assert.equal(result.other[0].content, 'Other post');
		assert.ok(result.before.every((draft) => draft.id === 'shared-post'));
	});

	await t.test(
		'latest synchronous text journal recovers saved drawings without copying image bytes',
		async () => {
			const result = await page.evaluate(async () => {
				const { writeDraft, writeEmergencyDraft, readDrafts } = window.drafts;
				const original = window.makeDraft(
					'journal-post',
					'writer',
					window.documentContent('Old text', { image: window.image })
				);
				original.base = {
					title: original.title,
					category: original.category,
					content: original.content,
					pinned: original.pinned
				};
				await writeDraft(original);
				const next = {
					...original,
					title: 'Latest title',
					content: window.documentContent('Latest text', { image: window.image }),
					updatedAt: '2026-09-28T01:00:01.000Z'
				};
				const synchronous = writeEmergencyDraft(next);
				const journal = localStorage.getItem(
					'labbook-blog-draft:' + window.drafts.draftIdentity('journal-post', 'writer')
				);
				return { synchronous, journal, recovered: (await readDrafts('journal-post'))[0] };
			});
			assert.equal(result.synchronous, true);
			assert.ok(result.journal.length < 1500);
			assert.doesNotMatch(result.journal, /data:image/);
			assert.equal(result.recovered.title, 'Latest title');
			assert.equal(JSON.parse(result.recovered.content).markdown, 'Latest text');
			assert.equal(JSON.parse(result.recovered.content).attachments.image.data.length, 100_022);
			assert.equal(JSON.parse(result.recovered.base.content).markdown, 'Old text');
			assert.equal(result.recovered.missingAttachmentIds, undefined);
		}
	);

	await t.test(
		'journal-only recovery uses the saved post images and marks images that never reached storage',
		async () => {
			const result = await page.evaluate(async () => {
				const { writeEmergencyDraft, readDrafts, writeDraft } = window.drafts;
				const content = window.documentContent('Unsaved text', {
					saved: window.image,
					pending: window.image
				});
				const draft = window.makeDraft('interrupted-post', 'writer', content);
				writeEmergencyDraft(draft);
				const recovered = (
					await readDrafts(
						'interrupted-post',
						window.documentContent('Saved', { saved: window.image })
					)
				)[0];
				let rejected = false;
				try {
					await writeDraft(recovered);
				} catch {
					rejected = true;
				}
				const emergencyRejected = !writeEmergencyDraft(recovered);
				return {
					recovered,
					rejected,
					emergencyRejected,
					again: (await readDrafts('interrupted-post'))[0]
				};
			});
			assert.deepEqual(result.recovered.missingAttachmentIds, ['pending']);
			assert.deepEqual(Object.keys(JSON.parse(result.recovered.content).attachments), ['saved']);
			assert.equal(JSON.parse(result.recovered.content).markdown, 'Unsaved text');
			assert.equal(result.rejected, true);
			assert.equal(result.emergencyRejected, true);
			assert.deepEqual(result.again.missingAttachmentIds, ['saved', 'pending']);
		}
	);

	await t.test(
		'closed connections reconnect and version changes do not trap the next save',
		async () => {
			const result = await page.evaluate(async () => {
				window.openedDatabases.at(-1).close();
				await window.drafts.writeDraft(window.makeDraft('reconnect-post', 'writer', 'After close'));
				await new Promise((resolve, reject) => {
					const request = indexedDB.open('labbook-blog-drafts', 2);
					request.onsuccess = () => {
						request.result.close();
						resolve();
					};
					request.onerror = () => reject(request.error);
				});
				await window.drafts.writeDraft(
					window.makeDraft('reconnect-post', 'writer', 'After version change')
				);
				return window.drafts.readDrafts('reconnect-post');
			});
			assert.equal(result[0].content, 'After version change');
		}
	);

	await t.test(
		'a stale journal cannot replace a newer full draft and corrupt journals do not hide it',
		async () => {
			const result = await page.evaluate(async () => {
				window.drafts.writeEmergencyDraft(window.makeDraft('newer-post', 'writer', 'Old journal'));
				await window.drafts.writeDraft(
					window.makeDraft(
						'newer-post',
						'writer',
						'Latest committed text',
						'2026-09-28T01:00:05.000Z'
					)
				);
				localStorage.setItem('labbook-blog-draft:invalid', '{');
				return window.drafts.readDrafts('newer-post');
			});
			assert.equal(result[0].content, 'Latest committed text');
		}
	);

	await t.test(
		'blocked localStorage is reported without stopping the IndexedDB backup',
		async () => {
			const result = await page.evaluate(async () => {
				const descriptor = Object.getOwnPropertyDescriptor(window, 'localStorage');
				Object.defineProperty(window, 'localStorage', {
					configurable: true,
					get() {
						throw new DOMException('Blocked', 'SecurityError');
					}
				});
				try {
					const draft = window.makeDraft('storage-denied-post', 'writer', 'Kept in IndexedDB');
					const emergency = window.drafts.writeEmergencyDraft(draft);
					await window.drafts.writeDraft(draft);
					return { emergency, recovered: await window.drafts.readDrafts(draft.id) };
				} finally {
					Object.defineProperty(window, 'localStorage', descriptor);
				}
			});
			assert.equal(result.emergency, false);
			assert.equal(result.recovered[0].content, 'Kept in IndexedDB');
		}
	);

	await t.test(
		'the editor fast path never reads image bytes during a synchronous text backup',
		async () => {
			const result = await page.evaluate(async () => {
				const document = JSON.parse(window.documentContent('Latest fast-path text'));
				document.attachments.saved = {
					name: 'drawing.png',
					mime: 'image/png',
					get data() {
						throw new Error('Image bytes must not be inspected while typing.');
					}
				};
				const draft = window.makeDraft('fast-path-post', 'writer', '');
				draft.base = { title: 'Base', category: 'General', pinned: false, content: '' };
				const emergency = window.drafts.writeEmergencyDraft(draft, {
					document,
					baseDocument: document
				});
				return {
					emergency,
					recovered: (
						await window.drafts.readDrafts(
							draft.id,
							window.documentContent('Saved', { saved: window.image })
						)
					)[0]
				};
			});
			assert.equal(result.emergency, true);
			assert.equal(JSON.parse(result.recovered.content).markdown, 'Latest fast-path text');
			assert.equal(result.recovered.missingAttachmentIds, undefined);
			assert.equal(JSON.parse(result.recovered.base.content).attachments.saved.name, 'drawing.png');
		}
	);

	await t.test(
		'an edit made while deleting an acknowledged draft keeps its emergency backup',
		async () => {
			const result = await page.evaluate(async () => {
				const draft = window.makeDraft('delete-race-post', 'writer', 'Acknowledged');
				await window.drafts.writeDraft(draft);
				window.drafts.writeEmergencyDraft(draft);
				const deleting = window.drafts.deleteDraft(draft.id, draft.writerId);
				window.drafts.writeEmergencyDraft({
					...draft,
					content: 'New unsaved edit',
					updatedAt: '2026-09-28T01:00:06.000Z'
				});
				await deleting;
				return window.drafts.readDrafts(draft.id);
			});
			assert.equal(result[0].content, 'New unsaved edit');
		}
	);

	await t.test('a temporarily blocked IndexedDB open does not poison future retries', async () => {
		const result = await page.evaluate(async () => {
			const retrying = await import('/drafts.js?retry');
			const original = indexedDB.open;
			indexedDB.open = () => {
				throw new DOMException('Temporarily blocked', 'SecurityError');
			};
			let rejected = false;
			try {
				await retrying.writeDraft(window.makeDraft('retry-post', 'writer'));
			} catch {
				rejected = true;
			} finally {
				indexedDB.open = original;
			}
			await retrying.writeDraft(window.makeDraft('retry-post', 'writer', 'Retry survived'));
			return { rejected, recovered: await retrying.readDrafts('retry-post') };
		});
		assert.equal(result.rejected, true);
		assert.equal(result.recovered[0].content, 'Retry survived');
	});
});
