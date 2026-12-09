import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyLibrary, normalizeLibrary, sameAttachment } from '../src/lib/labbook/model.ts';
import { renderMarkdown } from '../src/lib/labbook/editor.ts';
import { parseBoard, emptyBoard } from '../src/lib/corkboard/board.ts';
import { isStoredFileUrl, storedFilePath } from '../src/lib/stored-file.ts';

const url =
	'https://abc.supabase.co/storage/v1/object/public/labbook-files/' + 'a'.repeat(64) + '.webp';
const data = 'data:image/png;base64,iVBORw0KGgo=';

test('stored file URLs are strict', () => {
	assert.equal(isStoredFileUrl(url), true);
	assert.equal(isStoredFileUrl('http://abc.supabase.co/x.png'), false);
	assert.equal(isStoredFileUrl(`${url}?x=1`), false);
	assert.equal(isStoredFileUrl(`${url}"onerror="x`), false);
	assert.equal(storedFilePath('b'.repeat(64), 'application/pdf'), `${'b'.repeat(64)}.pdf`);
});

test('libraries accept stored or embedded attachments, never both', () => {
	const library = (attachments) => ({ ...emptyLibrary(), attachments });
	const stored = normalizeLibrary(
		library({
			a: { name: 'A', mime: 'image/webp', url },
			b: { name: 'B', mime: 'image/png', data }
		})
	).state.attachments;
	assert.deepEqual(stored.a, { name: 'A', mime: 'image/webp', url });
	assert.deepEqual(stored.b, { name: 'B', mime: 'image/png', data });
	assert.throws(() =>
		normalizeLibrary(library({ a: { name: 'A', mime: 'image/png', url, data } }))
	);
	assert.throws(() => normalizeLibrary(library({ a: { name: 'A', mime: 'image/png' } })));
	assert.throws(() =>
		normalizeLibrary(library({ a: { name: 'A', mime: 'image/png', url: 'javascript:x' } }))
	);
	assert.equal(sameAttachment(stored.a, { ...stored.a }), true);
	assert.equal(sameAttachment(stored.a, { ...stored.a, url: url.replace('aaaa', 'bbbb') }), false);
});

test('stored images render from their URL', () => {
	const html = renderMarkdown('![Figure](attachment:a)', {
		a: { name: 'A', mime: 'image/webp', url }
	});
	assert.match(html, new RegExp(`<img class="note-image" src="${url}"`));
});

test('corkboards accept stored image URLs', () => {
	const board = emptyBoard();
	board.cards.push({
		id: 'c1',
		kind: 'image',
		x: 0,
		y: 0,
		width: 240,
		height: 240,
		color: 'yellow',
		title: 'Image',
		text: '![x](attachment:i1)',
		url: '',
		image: url,
		attachments: { i1: { name: 'x', mime: 'image/webp', url } }
	});
	const parsed = parseBoard(board);
	assert.equal(parsed.cards[0].image, url);
	assert.deepEqual(parsed.cards[0].attachments.i1, { name: 'x', mime: 'image/webp', url });
	board.cards[0].image = 'https://abc.supabase.co/x.png?bad';
	assert.throws(() => parseBoard(board));
});
