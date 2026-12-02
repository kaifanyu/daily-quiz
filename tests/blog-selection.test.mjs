import assert from 'node:assert/strict';
import test from 'node:test';
import { mapSelection } from '../src/lib/blogs/selection.ts';

test('a remote insertion before a selection shifts both ends to the same original text', () => {
	const before = 'First paragraph.\n\nSelected words.';
	const after = `A new introduction.\n\n${before}`;
	const start = before.indexOf('Selected');
	const end = start + 'Selected words'.length;
	const mapped = mapSelection(before, after, start, end);
	assert.equal(after.slice(mapped.start, mapped.end), 'Selected words');
	assert.equal(mapped.start, after.indexOf('Selected'));
});

test('a deletion before an emoji selection preserves UTF-16 textarea offsets', () => {
	const before = 'Remove this.\n\n研究 🧪 remains.';
	const after = '研究 🧪 remains.';
	const start = before.indexOf('🧪');
	const mapped = mapSelection(before, after, start, start + '🧪'.length);
	assert.deepEqual(mapped, { start: after.indexOf('🧪'), end: after.indexOf('🧪') + 2 });
	assert.equal(after.slice(mapped.start, mapped.end), '🧪');
});

test('selection inside replaced text clamps safely while its unchanged suffix shifts', () => {
	assert.deepEqual(mapSelection('abcDEFghi', 'abcXghi', 4, 8), { start: 4, end: 6 });
	assert.deepEqual(mapSelection('abcDEFghi', 'abcghi', 4, 5), { start: 3, end: 3 });
	assert.deepEqual(mapSelection('unchanged', 'unchanged', 2, 7), { start: 2, end: 7 });
});
