import assert from 'node:assert/strict';
import test from 'node:test';
import { arrangeBlogImage, blogBlocks, figuresIn } from '../src/lib/blogs/image-layout.ts';
import { renderBlog, blogExcerpt } from '../src/lib/blogs/render.ts';
import { renderMarkdown } from '../src/lib/labbook/editor.ts';
import { resizedImageMarkdown } from '../src/lib/labbook/image-resize.ts';
import {
	emptyBlogDocument,
	parseBlogContent,
	serializeBlogContent
} from '../src/lib/blogs/model.ts';

const figure = (name) =>
	`![${name}](https://example.org/${name}.png){width=320}\n\n*Caption for **${name}**, with $x$.*`;
const row = (...figures) => `:::images\n\n${figures.join('\n\n')}\n\n:::`;
const figures = (source) => blogBlocks(source).flatMap(figuresIn);
const update = (source, action) => {
	const change = arrangeBlogImage(source, blogBlocks(source), action);
	assert.ok(change, 'expected an edit');
	assert.ok(
		figures(change.markdown).some((figure) => figure.start === change.selected),
		'selection points to the moved figure'
	);
	return change;
};

test('renders three images in a row with separate captions and no editor controls in reading mode', () => {
	const source = `## Start\n\n${row(figure('A'), figure('B'), figure('C'))}\n\nEnd`;
	const result = renderBlog(source);
	assert.match(result.html, /class="blog-image-row" data-columns="3"/);
	assert.equal((result.html.match(/<figcaption>/g) || []).length, 3);
	assert.doesNotMatch(result.html, /data-(?:block|figure|image)-|:::images/);
	assert.deepEqual(
		result.headings.map((h) => h.text),
		['Start']
	);
	assert.doesNotMatch(blogExcerpt(source), /:::|width=/);
	assert.equal(
		parseBlogContent(serializeBlogContent({ ...emptyBlogDocument(), markdown: source })).markdown,
		source
	);
});

test('groups two then three images, preserving captions and surrounding prose', () => {
	const source = `Intro\n\n${figure('A')}\n\nKeep this paragraph.\n\n${figure('B')}\n\n${figure('C')}\n\nEnd`;
	const first = update(source, { kind: 'group', source: figures(source)[0].start, direction: 1 });
	const second = update(first.markdown, { kind: 'group', source: first.selected, direction: 1 });
	assert.equal(blogBlocks(second.markdown).filter((b) => b.kind === 'row')[0].figures.length, 3);
	for (const name of ['A', 'B', 'C']) assert.ok(second.markdown.includes(figure(name)));
	assert.equal(second.markdown.match(/Keep this paragraph\./g).length, 1);
	assert.ok(second.markdown.startsWith('Intro\n\n'));
	assert.ok(second.markdown.endsWith('\n\nEnd'));
});

test('reorders inside a row and detaches the middle image without reversing reading order', () => {
	const source = row(figure('A'), figure('B'), figure('C'));
	const moved = update(source, { kind: 'step', source: figures(source)[1].start, direction: -1 });
	assert.equal(moved.markdown, row(figure('B'), figure('A'), figure('C')));
	const detached = update(source, { kind: 'detach', source: figures(source)[1].start });
	assert.equal(detached.markdown, [figure('A'), figure('B'), figure('C')].join('\n\n'));
	const firstDetached = update(source, { kind: 'detach', source: figures(source)[0].start });
	assert.equal(firstDetached.markdown, figure('A') + '\n\n' + row(figure('B'), figure('C')));
});

test('moves an image across text, lists and code together with its caption', () => {
	const prose =
		'## Heading\n\nParagraph with **bold**.\n\n- First\n- Second\n\n```md\n' +
		figure('fake') +
		'\n```';
	const source = figure('A') + '\n\n' + prose + '\n\n' + figure('B');
	const blocks = blogBlocks(source);
	const moved = update(source, {
		kind: 'move',
		source: figures(source)[1].start,
		target: blocks[1].start,
		placement: 'before'
	});
	assert.ok(moved.markdown.includes(figure('B') + '\n\n' + prose));
	assert.equal(figures(moved.markdown).length, 2);
	assert.ok(moved.markdown.startsWith(figure('A')));
});

test('dragging beside an image builds a row in the requested order and respects the three-image limit', () => {
	const source = [figure('A'), row(figure('B'), figure('C'))].join('\n\n');
	const all = figures(source);
	const change = update(source, {
		kind: 'move',
		source: all[0].start,
		target: all[2].start,
		placement: 'beside-before'
	});
	assert.equal(change.markdown.trim(), row(figure('B'), figure('A'), figure('C')));
	const full = row(figure('A'), figure('B'), figure('C')) + '\n\n' + figure('D');
	assert.equal(
		arrangeBlogImage(full, blogBlocks(full), {
			kind: 'group',
			source: figures(full)[3].start,
			direction: -1
		}),
		null
	);
	assert.equal(
		arrangeBlogImage(full, blogBlocks(full), {
			kind: 'move',
			source: figures(full)[3].start,
			target: figures(full)[0].start,
			placement: 'beside-after'
		}),
		null
	);
});

test('moving out of and between rows removes obsolete row markers', () => {
	const source = row(figure('A'), figure('B')) + '\n\nMiddle\n\n' + row(figure('C'), figure('D'));
	const all = figures(source);
	const result = update(source, {
		kind: 'move',
		source: all[1].start,
		target: all[2].start,
		placement: 'beside-after'
	});
	assert.equal(
		result.markdown,
		figure('A') + '\n\nMiddle\n\n' + row(figure('C'), figure('B'), figure('D'))
	);
	const outside = update(result.markdown, {
		kind: 'move',
		source: result.selected,
		target: figures(result.markdown)[1].start,
		placement: 'before'
	});
	assert.ok(outside.markdown.includes(figure('B') + '\n\n' + row(figure('C'), figure('D'))));
});

test('duplicate images retain separate captions and source positions after move and resize', () => {
	const same = '![Same](https://example.org/same.png)';
	const source = same + '\n\n*First caption.*\n\n' + same + '\n\n*Second caption.*';
	const moved = update(source, { kind: 'step', source: figures(source)[1].start, direction: -1 });
	assert.ok(moved.markdown.startsWith(same + '\n\n*Second caption.*'));
	const grouped = update(moved.markdown, { kind: 'group', source: moved.selected, direction: 1 });
	const html = renderBlog(grouped.markdown, {}, true).html;
	const locations = [...html.matchAll(/data-image-start="(\d+)" data-image-end="(\d+)"/g)];
	const sized = resizedImageMarkdown(grouped.markdown, {
		start: Number(locations[1][1]),
		end: Number(locations[1][2]),
		width: 150
	});
	assert.match(sized, /\{width=150\}\n\n\*First caption/);
	assert.equal(figures(sized).length, 2);
});

test('invalid galleries and image-like text remain intact, with active HTML escaped', () => {
	for (const source of [
		'```md\n' + row(figure('A'), figure('B')) + '\n```',
		':::images\n\nSome text\n\n' + figure('A') + '\n\n:::',
		':::images\n\n' + figure('A')
	]) {
		assert.ok(!blogBlocks(source).some((block) => block.kind === 'row'));
		assert.ok(renderBlog(source).html.includes(':::images'));
	}
	const source =
		row(figure('A'), '![Unsafe](javascript:alert(1))') + '\n\n<script>alert(1)</script>';
	assert.doesNotMatch(renderBlog(source).html, /<script|src="javascript:/);
	const imagesInCode = '```md\n' + figure('A') + '\n```';
	assert.equal(figures(imagesInCode).length, 0);
});

test('block collection is identical to the shared renderer and keeps CRLF source offsets', () => {
	const source = [
		'# Heading',
		'',
		'$$',
		'x = y',
		'$$',
		'',
		'- First',
		'  - Nested',
		'',
		'> Quote',
		'',
		'```md',
		'![Fake](https://example.org/fake.png)',
		'```',
		'',
		figure('A')
	].join('\r\n');
	const blocks = [];
	const html = renderMarkdown(source, {}, true, (b) => blocks.push(b));
	assert.equal(blocks.map((b) => b.html).join(''), html);
	const change = update(source, { kind: 'step', source: figures(source)[0].start, direction: -1 });
	assert.ok(change.markdown.includes('\r\n\r\n```md'));
	assert.equal(figures(change.markdown).length, 1);
});
