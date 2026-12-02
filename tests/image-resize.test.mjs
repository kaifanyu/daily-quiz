import assert from 'node:assert/strict';
import test from 'node:test';
import { renderMarkdown } from '../src/lib/labbook/editor.ts';
import { resizedImageMarkdown } from '../src/lib/labbook/image-resize.ts';
import { blogExcerpt, renderBlog } from '../src/lib/blogs/render.ts';
import {
	emptyBlogDocument,
	parseBlogContent,
	serializeBlogContent
} from '../src/lib/blogs/model.ts';

const image = '![Diagram](<https://example.org/figure(1).png> "Original title")';
const positions = (source, attachments = {}) =>
	[
		...renderMarkdown(source, attachments, true).matchAll(
			/<img\b[^>]*data-image-start="(\d+)" data-image-end="(\d+)"[^>]*>/g
		)
	].map(([, start, end]) => ({ start: Number(start), end: Number(end) }));

test('sizing round-trips with blog content, titles, captions and surrounding text', () => {
	const original = `Before\n\n${image}\n\n*Caption.*\n\nAfter`;
	const resized = resizedImageMarkdown(original, { ...positions(original)[0], width: 320.4 });
	assert.equal(resized, original.replace(image, `${image}{width=320}`));
	const document = parseBlogContent(
		serializeBlogContent({ ...emptyBlogDocument(), markdown: resized })
	);
	assert.equal(document.markdown, resized);
	assert.equal(blogExcerpt(resized), 'Before Caption. After');
	assert.match(
		renderBlog(resized).html,
		/<figure><img width="320"[^>]*><figcaption>Caption\.<\/figcaption><\/figure>/
	);
	assert.equal(
		resizedImageMarkdown(resized, { ...positions(resized)[0], width: 480 }),
		original.replace(image, `${image}{width=480}`)
	);
});

test('source locations distinguish duplicate images and ignore code, escapes, and math', () => {
	const original = [
		'```md',
		image,
		'```',
		`\`${image}\``,
		`\\${image}`,
		`$${image}$`,
		'',
		image,
		'',
		image
	].join('\n');
	const found = positions(original);
	assert.equal(found.length, 2);
	assert.equal(found[0].start, original.lastIndexOf(image, original.lastIndexOf(image) - 1));
	const second = original.lastIndexOf(image);
	assert.equal(found[1].start, second);
	const resized = resizedImageMarkdown(original, { ...found[1], width: 200 });
	assert.equal(resized, original.slice(0, second) + image + '{width=200}');
});

test('source positions survive nested lists, quotes, headings, emphasis and CRLF', () => {
	const original = [
		'## ' + image,
		'',
		'> - [x] **' + image + '**',
		'>   - *' + image + '*',
		'',
		'1. Parent',
		'   - ' + image,
		'',
		'Text on one line',
		image
	].join('\r\n');
	const found = positions(original);
	assert.equal(found.length, 5);
	for (const location of found) {
		assert.equal(original.slice(location.start, location.end), image);
		const resized = resizedImageMarkdown(original, { ...location, width: 300 });
		assert.equal(
			resized,
			original.slice(0, location.end) + '{width=300}' + original.slice(location.end)
		);
	}
});

test('attachments resize while invalid widths and HTML remain inert', () => {
	const attachments = {
		diagram: { name: 'diagram.png', mime: 'image/png', data: 'data:image/png;base64,aW1hZ2U=' }
	};
	const source = '![Attached](attachment:diagram){width=180}';
	assert.match(renderMarkdown(source, attachments), /<img width="180"/);
	assert.equal(positions(source, attachments)[0].end, source.length);
	for (const width of ['0', '47', '2401', '99999', '100%;color:red', '100" onload="alert(1)']) {
		const html = renderMarkdown(`${image}{width=${width}}`);
		assert.doesNotMatch(html.match(/<img\b[^>]*>/)[0], /\bwidth=/);
	}
	assert.doesNotMatch(renderMarkdown(`${image}{width=320}`), /data-image-/);
	assert.equal(resizedImageMarkdown(image, { start: 0, end: image.length, width: NaN }), image);
});
