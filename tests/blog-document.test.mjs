import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
	emptyBlogDocument,
	isBlogContent,
	parseBlogContent,
	parseBlogSummary,
	serializeBlogContent,
	validateBlogDocument
} from '../src/lib/blogs/model.ts';
import { renderBlog } from '../src/lib/blogs/render.ts';
import { SAMPLE_BLOG_ID, sampleBlogNote } from '../src/lib/blogs/sample.ts';
import { renderMarkdown, renderMath } from '../src/lib/labbook/editor.ts';

const image = () => ({
	name: 'diagram.png',
	mime: 'image/png',
	data: 'data:image/png;base64,aW1hZ2U='
});
const document = () => ({
	...emptyBlogDocument(),
	markdown:
		'## A question\n\nKeep trailing spaces.  \n\n$\\alpha < 1$\n\n![Diagram](attachment:figure-1)\n\n研究 🧪\n',
	description: 'An experiment with equations and images.',
	author: 'Labbook',
	attachments: {
		'figure-1': image(),
		'paper-1': {
			name: 'source.pdf',
			mime: 'application/pdf',
			data: 'data:application/pdf;base64,JVBERg=='
		}
	}
});

test('blog summaries read text metadata without decoding the embedded attachments', () => {
	const original = document();
	original.markdown = 'A literal JSON example: ,"attachments":{}';
	const serialized = serializeBlogContent(original);
	const summary = parseBlogSummary(serialized);
	assert.equal(summary.markdown, original.markdown);
	assert.equal(summary.description, original.description);
	assert.deepEqual(summary.attachments, {});
	assert.deepEqual(parseBlogContent(serialized).attachments, original.attachments);
	assert.equal(isBlogContent(serialized), true);
	// Imported documents whose image map precedes text fields remain readable.
	const imported = JSON.stringify({
		format: original.format,
		version: 1,
		attachments: original.attachments,
		markdown: 'Imported',
		description: '',
		author: ''
	});
	assert.equal(parseBlogSummary(imported).markdown, 'Imported');
});

test('blog serialization preserves exact markdown, metadata and every attachment', () => {
	const original = document();
	const before = structuredClone(original);
	const serialized = serializeBlogContent(original);
	assert.equal(isBlogContent(serialized), true);
	assert.deepEqual(parseBlogContent(serialized), before);
	assert.deepEqual(original, before);
	assert.match(
		renderBlog(original.markdown, original.attachments).html,
		/src="data:image\/png;base64,aW1hZ2U="/
	);
});

test('validated documents and empty documents do not share mutable attachment state', () => {
	const original = document();
	const validated = validateBlogDocument(original);
	validated.attachments['figure-1'].name = 'Edited label';
	delete validated.attachments['paper-1'];
	assert.equal(original.attachments['figure-1'].name, 'diagram.png');
	assert.ok(original.attachments['paper-1']);
	const empty = emptyBlogDocument();
	empty.attachments.example = image();
	assert.deepEqual(emptyBlogDocument().attachments, {});
});

test('malformed blog structure and non-text fields are rejected without coercion', () => {
	for (const input of [null, undefined, true, 1, [], 'text', {}]) {
		assert.throws(() => validateBlogDocument(input), /blog|format/i);
	}
	for (const field of ['markdown', 'description', 'author', 'attachments']) {
		const missing = document();
		delete missing[field];
		assert.throws(() => validateBlogDocument(missing), undefined, `missing ${field}`);
	}
	for (const field of ['markdown', 'description', 'author']) {
		for (const invalid of [null, 123, [], {}]) {
			assert.throws(
				() => validateBlogDocument({ ...document(), [field]: invalid }),
				/invalid|text/i
			);
		}
	}
	for (const version of [0, 2, '1', null]) {
		assert.throws(() => validateBlogDocument({ ...document(), version }), /format/i);
	}
});

test('text limits accept the boundary and reject oversized metadata or markdown', () => {
	for (const [field, limit] of [
		['author', 200],
		['description', 1000],
		['markdown', 2_000_000]
	]) {
		const boundary = { ...emptyBlogDocument(), [field]: 'a'.repeat(limit) };
		assert.equal(validateBlogDocument(boundary)[field].length, limit);
		assert.throws(
			() => validateBlogDocument({ ...boundary, [field]: `${boundary[field]}a` }),
			/too long/i
		);
	}
});

test('attachment validation rejects executable formats, mismatched MIME and invalid payloads', () => {
	const badAttachments = [
		null,
		[],
		'not an attachment map',
		{ example: 'data:image/png;base64,aW1hZ2U=' },
		{ example: { ...image(), mime: 'image/svg+xml', data: 'data:image/svg+xml;base64,PHN2Zz4=' } },
		{ example: { ...image(), mime: 'text/html', data: 'data:text/html;base64,PHNjcmlwdD4=' } },
		{ example: { ...image(), data: 'javascript:alert(1)' } },
		{ example: { ...image(), mime: 'image/jpeg' } },
		{ example: { ...image(), data: 'data:image/png;base64,' } },
		{ example: { ...image(), data: 'data:image/png;base64,not-base64!' } },
		{ 'invalid/id': image() }
	];
	for (const attachments of badAttachments) {
		assert.throws(() => validateBlogDocument({ ...emptyBlogDocument(), attachments }));
	}
});

test('recognized malformed or unsupported structured posts cannot become legacy plain text', () => {
	assert.throws(() => parseBlogContent(JSON.stringify({ ...document(), author: null })), /author/i);
	assert.throws(
		() => parseBlogContent(JSON.stringify({ ...document(), version: 2 })),
		/format|version/i
	);
	assert.throws(
		() => parseBlogContent(JSON.stringify({ format: 'labbook-blog', markdown: 'Keep me' })),
		/format|version/i
	);
});

test('legacy text remains exactly readable before explicit migration', () => {
	const legacy = '# My old note\n\n  Keep these spaces.\n\n$\\gamma$\n';
	assert.equal(isBlogContent(legacy), false);
	assert.equal(parseBlogContent(legacy).markdown, legacy);
	assert.equal(parseBlogContent(serializeBlogContent(parseBlogContent(legacy))).markdown, legacy);
});

test('Markdown rejects executable image schemes and escapes raw HTML', () => {
	for (const url of [
		'javascript:alert(1)',
		'JaVaScRiPt:alert(1)',
		'java%0ascript:alert(1)',
		'data:image/svg+xml,%3Csvg%20onload=alert(1)%3E',
		'data:text/html,%3Cscript%3Ealert(1)%3C/script%3E',
		'data:image/png;base64,aW1hZ2U=',
		'file:///private/image.png',
		'blob:https://example.org/id',
		'//example.org/image.png'
	]) {
		assert.doesNotMatch(renderMarkdown(`![Example](${url})`), /<img\b/i, url);
	}
	const raw =
		'<script>alert(1)</script><svg onload="alert(2)"></svg><img src=x onerror="alert(3)">';
	const html = renderBlog(raw).html;
	assert.doesNotMatch(html, /<(?:script|svg|img)\b/i);
	assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
	assert.match(html, /onerror=&quot;alert\(3\)&quot;/);
});

test('unvalidated attachment objects cannot bypass the image renderer safe formats', () => {
	for (const attachment of [
		{ ...image(), mime: 'image/svg+xml', data: 'data:image/svg+xml;base64,PHN2Zz4=' },
		{ ...image(), data: 'data:text/html;base64,PHNjcmlwdD4=' },
		{ ...image(), mime: 'image/jpeg' },
		{ ...image(), data: 'javascript:alert(1)' }
	]) {
		assert.doesNotMatch(
			renderMarkdown('![Diagram](attachment:figure)', { figure: attachment }),
			/<img\b/
		);
	}
	const inherited = Object.create({ figure: image() });
	assert.doesNotMatch(renderMarkdown('![Diagram](attachment:figure)', inherited), /<img\b/);
});

test('remote HTTPS images remain usable while source and alt attributes are escaped', () => {
	const markdown =
		'![' +
		'" onerror="alert(1) <svg/onload=alert(2)>' +
		'](https://example.org/figure.png?a=1&b="x")';
	const html = renderMarkdown(markdown);
	const tag = html.match(/<img\b[^>]*>/)?.[0];
	assert.ok(tag);
	const attributes = Object.fromEntries(
		[...tag.matchAll(/([a-z-]+)="([^"]*)"/g)].map((match) => [match[1], match[2]])
	);
	assert.deepEqual(Object.keys(attributes).sort(), [
		'alt',
		'class',
		'decoding',
		'loading',
		'referrerpolicy',
		'src'
	]);
	assert.equal(attributes.src, 'https://example.org/figure.png?a=1&amp;b=%22x%22');
	assert.equal(attributes.alt, '&quot; onerror=&quot;alert(1) &lt;svg/onload=alert(2)&gt;');
	assert.equal(attributes.referrerpolicy, 'no-referrer');
});

test('angled image destinations preserve parentheses and consume optional quoted titles', () => {
	const html = renderMarkdown(
		'![A diagram](<https://example.org/figure(1).png?a=1&b=2> "Original \\"figure\\"")'
	);
	assert.match(html, /src="https:\/\/example\.org\/figure\(1\)\.png\?a=1&amp;b=2"/);
	assert.match(html, /alt="A diagram"/);
	assert.doesNotMatch(html, /Original|&gt;|&quot;figure/);
	for (const destination of [
		'javascript:alert(1)',
		'data:image/svg+xml,<svg>',
		'//example.org/figure.png'
	]) {
		assert.doesNotMatch(renderMarkdown(`![Unsafe](<${destination}> "A title")`), /<img\b/);
	}
});

test('local figures and immediately following italic captions form semantic figures', () => {
	const { html } = renderBlog(
		'![Diagram](/blogs/video-diffusion/denoising-pipeline.svg)\n\n*Figure 1. An <unsafe> label & explanation.*\n\nOrdinary paragraph.'
	);
	assert.match(
		html,
		/<figure><img\b[^>]*><figcaption>Figure 1\. An &lt;unsafe&gt; label &amp; explanation\.<\/figcaption><\/figure>/
	);
	assert.match(html, /<p>Ordinary paragraph\.<\/p>$/);
	assert.doesNotMatch(html, /<unsafe>/);
});

test('TOC IDs stay unique when repeated headings collide with natural numbered headings', () => {
	const { html, headings } = renderBlog(
		'## Same\n\n## Same\n\n## Same-2\n\n## Same\n\n## !!!\n\n## Heading'
	);
	assert.equal(headings.length, 6);
	assert.equal(new Set(headings.map((heading) => heading.id)).size, headings.length);
	for (const heading of headings) {
		assert.equal(html.split(`id="${heading.id}"`).length - 1, 1);
		assert.match(heading.id, /^section-[\p{L}\p{N}-]+$/u);
	}
});

test('code fences and escaped HTML headings never become TOC entries', () => {
	const source = [
		'# Visible **title**',
		'',
		'```html',
		'## Fake heading',
		'<h2>Also fake</h2>',
		'```',
		'',
		'<h2 id="injected">Still text</h2>',
		'',
		'### Final heading'
	].join('\n');
	const { html, headings } = renderBlog(source);
	assert.deepEqual(
		headings.map(({ text, level }) => ({ text, level })),
		[
			{ text: 'Visible title', level: 2 },
			{ text: 'Final heading', level: 3 }
		]
	);
	assert.match(
		html,
		/<pre><code class="language-html">## Fake heading\n&lt;h2&gt;Also fake&lt;\/h2&gt;<\/code><\/pre>/
	);
	assert.doesNotMatch(html, /id="injected"/);
});

test('equations have escaped, readable fallback text before KaTeX loads', () => {
	assert.equal(
		renderMath('x < y & z', false),
		'<code class="math-fallback">$x &lt; y &amp; z$</code>'
	);
	const { html } = renderBlog('$$\n\\frac{a}{b} < 1\n$$\n\nContinue with $\\alpha$ here.');
	assert.match(html, /<code class="math-fallback">\$\$\\frac\{a\}\{b\} &lt; 1\$\$<\/code>/);
	assert.match(html, /Continue with <code class="math-fallback">\$\\alpha\$<\/code> here\./);
});

test('KaTeX is called without trusted HTML and a rendering failure preserves the source', (t) => {
	const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
	const calls = [];
	Object.defineProperty(globalThis, 'window', {
		configurable: true,
		value: {
			katex: {
				renderToString: (source, options) => {
					calls.push({ source, options });
					throw new Error('Bad formula');
				}
			}
		}
	});
	t.after(() => {
		if (previous) Object.defineProperty(globalThis, 'window', previous);
		else delete globalThis.window;
	});
	const result = renderMath('\\htmlClass{bad}{<script>}', true);
	assert.equal(calls.length, 1);
	assert.equal(calls[0].options.trust, false);
	assert.equal(calls[0].options.displayMode, true);
	assert.ok(calls[0].options.maxExpand <= 1000);
	assert.match(result, /math-fallback/);
	assert.match(result, /&lt;script&gt;/);
	assert.doesNotMatch(result, /<script>/);
});

test('the original sample round-trips and renders its equations, figures and navigation', async () => {
	const note = sampleBlogNote();
	assert.equal(note.id, SAMPLE_BLOG_ID);
	const doc = parseBlogContent(note.content);
	assert.equal(doc.author, 'Labbook');
	assert.deepEqual(parseBlogContent(serializeBlogContent(doc)), doc);
	const { html, headings } = renderBlog(doc.markdown, doc.attachments);
	assert.equal(headings.length, 6);
	assert.equal(new Set(headings.map(({ id }) => id)).size, 6);
	assert.equal((html.match(/<figure>/g) ?? []).length, 2);
	assert.equal((html.match(/<figcaption>/g) ?? []).length, 2);
	assert.equal((html.match(/<pre><code/g) ?? []).length, 1);
	assert.ok((html.match(/class="math-fallback"/g) ?? []).length >= 3);
	assert.match(html, /href="https:\/\/arxiv\.org\/abs\/2006\.11239"/);
	for (const [, relativePath] of doc.markdown.matchAll(/!\[[^\]]*\]\((\/blogs\/[^)]+)\)/g)) {
		const svg = await readFile(new URL(`../static${relativePath}`, import.meta.url), 'utf8');
		assert.match(svg, /<svg\b/);
		assert.match(svg, /<title\b/);
		assert.doesNotMatch(svg, /<(?:script|foreignObject)\b|\bon(?:load|error)=/i);
	}
});
