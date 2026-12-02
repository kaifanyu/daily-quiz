import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeBlogSnapshots } from '../src/lib/blogs/merge.ts';
import { emptyBlogDocument } from '../src/lib/blogs/model.ts';

function snapshot(markdown, extra = {}) {
	return {
		id: 'post',
		title: 'A post',
		category: 'Research',
		pinned: false,
		updated_at: '2026-09-28T12:00:00.000Z',
		document: { ...emptyBlogDocument(), markdown },
		...extra
	};
}

function merge(base, local, remote) {
	return mergeBlogSnapshots(snapshot(base), snapshot(local), snapshot(remote));
}

const image = (name) => ({ name, mime: 'image/png', data: `data:image/png;base64,${name}` });

test('independent paragraph edits and several changes on each side merge exactly', () => {
	const base = 'First paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n\nFourth paragraph.\n';
	const local = base.replace('First', 'Updated first').replace('Third', 'Edited third');
	const remote = base.replace('Second', 'Updated second').replace('Fourth', 'Edited fourth');
	const result = merge(base, local, remote);
	assert.deepEqual(result.conflicts, []);
	assert.equal(
		result.snapshot.document.markdown,
		'Updated first paragraph.\n\nUpdated second paragraph.\n\nEdited third paragraph.\n\nEdited fourth paragraph.\n'
	);
});

test('multiple independent same-line edits merge without losing unchanged spaces', () => {
	const base = 'Alpha  beta gamma delta epsilon zeta.';
	const local = base.replace('Alpha', 'ALPHA').replace('delta', 'DELTA');
	const remote = base.replace('beta', 'BETA').replace('zeta', 'ZETA');
	assert.equal(
		merge(base, local, remote).snapshot.document.markdown,
		'ALPHA  BETA gamma DELTA epsilon ZETA.'
	);
});

test('independent insertions and deletions compose at original document coordinates', () => {
	const base = 'Intro\n\nDelete this paragraph.\n\nKeep this paragraph.\n\nEnd\n';
	const local = base.replace('Delete this paragraph.\n\n', '');
	const remote = base.replace('End', 'New section\n\nEnd');
	assert.equal(
		merge(base, local, remote).snapshot.document.markdown,
		'Intro\n\nKeep this paragraph.\n\nNew section\n\nEnd\n'
	);
	assert.equal(
		merge('abc def ghi', 'abc ghi', 'abc def GHI').snapshot.document.markdown,
		'abc GHI'
	);
});

test('same-point insertions conflict unless both edits are identical', () => {
	assert.deepEqual(merge('A B', 'A left B', 'A right B'), {
		snapshot: null,
		conflicts: ['markdown']
	});
	assert.equal(merge('A B', 'A same B', 'A same B').snapshot.document.markdown, 'A same B');
	assert.equal(merge('', 'same', 'same').snapshot.document.markdown, 'same');
	assert.deepEqual(merge('', 'one', 'two').conflicts, ['markdown']);
});

test('overlapping replacement and edit-inside-deletion conflict with no partial snapshot', () => {
	assert.deepEqual(merge('Hello world.', 'Hello moon.', 'Hello planet.'), {
		snapshot: null,
		conflicts: ['markdown']
	});
	assert.deepEqual(merge('First\nSecond\nThird', 'First\nThird', 'First\nEdited Second\nThird'), {
		snapshot: null,
		conflicts: ['markdown']
	});
});

test('identical edits made on both sides are applied once alongside other edits', () => {
	const base = 'First\n\nCommon\n\nLast';
	const local = base.replace('First', 'New first').replace('Common', 'Shared edit');
	const remote = base.replace('Last', 'New last').replace('Common', 'Shared edit');
	assert.equal(
		merge(base, local, remote).snapshot.document.markdown,
		'New first\n\nShared edit\n\nNew last'
	);
});

test('CRLF, emoji, and non-Latin source text survive disjoint edits exactly', () => {
	const base = '研究 🧪 alpha.\r\n\r\nDiagram 🖼️ beta.\r\n';
	const local = base.replace('🧪', '🔬').replace('alpha', 'ALPHA');
	const remote = base.replace('beta', 'BETA');
	assert.equal(
		merge(base, local, remote).snapshot.document.markdown,
		'研究 🔬 ALPHA.\r\n\r\nDiagram 🖼️ BETA.\r\n'
	);
	assert.deepEqual(merge('🧪 end', '🔬 end', '😀 end').conflicts, ['markdown']);
});

test('unchanged side accepts the changed side and newer server revision is retained', () => {
	const base = snapshot('Base');
	const local = snapshot('Updated');
	const remote = snapshot('Base', { updated_at: '2026-09-28T12:01:00.000Z' });
	const result = mergeBlogSnapshots(base, local, remote);
	assert.equal(result.snapshot.document.markdown, 'Updated');
	assert.equal(result.snapshot.updated_at, remote.updated_at);
	assert.equal(merge('Base', 'Base', 'Updated').snapshot.document.markdown, 'Updated');
});

test('metadata merges independently and conflicting fields are explicitly named', () => {
	const base = snapshot('Base');
	const local = { ...structuredClone(base), title: 'New title', pinned: true };
	const remote = { ...structuredClone(base), category: 'Projects' };
	remote.document.author = 'Author';
	remote.document.description = 'Summary';
	const result = mergeBlogSnapshots(base, local, remote);
	assert.equal(result.snapshot.title, 'New title');
	assert.equal(result.snapshot.pinned, true);
	assert.equal(result.snapshot.category, 'Projects');
	assert.equal(result.snapshot.document.author, 'Author');
	assert.equal(result.snapshot.document.description, 'Summary');
	remote.title = 'Other title';
	local.document.description = 'Other summary';
	assert.deepEqual(mergeBlogSnapshots(base, local, remote), {
		snapshot: null,
		conflicts: ['title', 'description']
	});
});

test('attachment additions union, removed IDs remain recoverable, and collisions conflict', () => {
	const base = snapshot('Base');
	base.document.attachments.original = image('original');
	const local = structuredClone(base);
	delete local.document.attachments.original;
	local.document.attachments.left = image('left');
	const remote = structuredClone(base);
	remote.document.attachments.right = image('right');
	const originalInputs = structuredClone([base, local, remote]);
	const result = mergeBlogSnapshots(base, local, remote);
	assert.deepEqual(result.snapshot.document.attachments, {
		original: image('original'),
		left: image('left'),
		right: image('right')
	});
	assert.deepEqual([base, local, remote], originalInputs);
	result.snapshot.document.attachments.left.name = 'Changed output';
	assert.equal(local.document.attachments.left.name, 'left');
	remote.document.attachments.left = image('collision');
	assert.deepEqual(mergeBlogSnapshots(base, local, remote), {
		snapshot: null,
		conflicts: ['attachments.left']
	});
});

test('reordering one image and editing a separate paragraph preserves all images and captions', () => {
	const a = '![A](attachment:a)\n\n*Caption A.*';
	const b = '![B](attachment:b)\n\n*Caption B.*';
	const c = '![C](attachment:c)\n\n*Caption C.*';
	const base = [a, b, c, 'A final paragraph.'].join('\n\n');
	const local = [b, c, a, 'A final paragraph.'].join('\n\n');
	const remote = base.replace('A final paragraph.', 'A final paragraph with more detail.');
	assert.equal(
		merge(base, local, remote).snapshot.document.markdown,
		[b, c, a, 'A final paragraph with more detail.'].join('\n\n')
	);
});

test('incompatible concurrent moves cannot duplicate or silently lose a drawing', () => {
	const a = '![A](attachment:a)\n\n*Caption A.*';
	const b = '![B](attachment:b)\n\n*Caption B.*';
	const c = '![C](attachment:c)\n\n*Caption C.*';
	const d = '![D](attachment:d)\n\n*Caption D.*';
	const base = [a, b, c, d].join('\n\n');
	const local = [b, a, c, d].join('\n\n');
	const remote = [b, c, d, a].join('\n\n');
	assert.deepEqual(merge(base, local, remote), { snapshot: null, conflicts: ['markdown'] });
});

test('large posts merge nearby independent edits with bounded diff memory', () => {
	const body = 'A long unchanged paragraph with exact whitespace.  \n\n'.repeat(36_000);
	const base = `First section.\n\n${body}Last section.\n`;
	const local = base.replace('First section.', 'Updated first section.');
	const remote = base.replace('Last section.', 'Updated last section.');
	assert.equal(
		merge(base, local, remote).snapshot.document.markdown,
		`Updated first section.\n\n${body}Updated last section.\n`
	);
	const giantLine = 'x'.repeat(1_999_900);
	assert.deepEqual(
		merge(giantLine, `a${giantLine.slice(1, -1)}b`, `c${giantLine.slice(1, -1)}d`).conflicts,
		['markdown']
	);
});

test('snapshots belonging to different posts never merge', () => {
	assert.deepEqual(
		mergeBlogSnapshots(snapshot('Base'), snapshot('Edit'), snapshot('Other', { id: 'other' })),
		{ snapshot: null, conflicts: ['id'] }
	);
});

test('explicit local conflict resolution retains unrelated remote and local edits', () => {
	const base = snapshot('First\n\nShared paragraph.\n\nLast');
	const local = snapshot('Edited first\n\nMy paragraph.\n\nLast', { title: 'My title' });
	const remote = snapshot('First\n\nTheir paragraph.\n\nEdited last', {
		title: 'Their title',
		category: 'Remote category'
	});
	const result = mergeBlogSnapshots(base, local, remote, { prefer: 'local' });
	assert.deepEqual(result.conflicts, ['markdown', 'title']);
	assert.equal(result.snapshot.document.markdown, 'Edited first\n\nMy paragraph.\n\nEdited last');
	assert.equal(result.snapshot.title, 'My title');
	assert.equal(result.snapshot.category, 'Remote category');
});

test('explicit remote conflict resolution retains unrelated local edits', () => {
	const base = snapshot('First\n\nShared paragraph.\n\nLast');
	const local = snapshot('Edited first\n\nMy paragraph.\n\nLast', { title: 'My title' });
	const remote = snapshot('First\n\nTheir paragraph.\n\nEdited last', { title: 'Their title' });
	const result = mergeBlogSnapshots(base, local, remote, { prefer: 'remote' });
	assert.deepEqual(result.conflicts, ['markdown', 'title']);
	assert.equal(
		result.snapshot.document.markdown,
		'Edited first\n\nTheir paragraph.\n\nEdited last'
	);
	assert.equal(result.snapshot.title, 'Their title');
});

test('deterministic independent edits preserve both sides over varied repeated text', () => {
	let seed = 17019;
	function random(length) {
		let text = '';
		const alphabet = ['a', 'b', 'c', ' ', '🧪', '研'];
		for (let index = 0; index < length; index++) {
			seed = (seed * 1664525 + 1013904223) >>> 0;
			text += alphabet[seed % alphabet.length];
		}
		return text;
	}
	for (let index = 0; index < 250; index++) {
		const originalLeft = random(40);
		const originalRight = random(40);
		const changedLeft = random(35 + (index % 11));
		const changedRight = random(35 + (index % 9));
		const separator = '\n\nUnique separator remains intact.\n\n';
		const base = originalLeft + separator + originalRight;
		const local = changedLeft + separator + originalRight;
		const remote = originalLeft + separator + changedRight;
		const expected = changedLeft + separator + changedRight;
		assert.equal(merge(base, local, remote).snapshot?.document.markdown, expected, `case ${index}`);
		assert.equal(
			merge(base, remote, local).snapshot?.document.markdown,
			expected,
			`reverse ${index}`
		);
	}
});
