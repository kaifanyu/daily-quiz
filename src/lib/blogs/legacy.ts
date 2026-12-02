import TurndownService from 'turndown';
import { createDocument } from '@mixmark-io/domino';
import { emptyNotes } from '../labbook/model.ts';
import type { Concept } from '../labbook/types.ts';
import type { Note } from '../types/quiz.ts';

/** Future versions of the new post format must never be mistaken for legacy notes. */
export function isModernBlogContent(content: string): boolean {
	try {
		return JSON.parse(content)?.format === 'labbook-blog';
	} catch {
		return false;
	}
}

function destination(value: string, image: boolean): string {
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		throw new Error(
			'A legacy note contains a relative or invalid link. Resolve it before migrating.'
		);
	}
	if (!(image ? ['http:', 'https:'] : ['http:', 'https:', 'mailto:']).includes(url.protocol)) {
		throw new Error(
			'A legacy note contains an unsupported image or link URL. Resolve it before migrating.'
		);
	}
	// Angle destinations preserve parentheses, while encoded brackets cannot end the destination.
	return `<${url.href.replace(/</g, '%3C').replace(/>/g, '%3E')}>`;
}

const label = (value: string) => value.replace(/[\\[\]]/g, '\\$&').replace(/[\r\n]+/g, ' ');
const title = (value: string | null) =>
	value
		? ` "${value
				.replace(/\\/g, '\\\\')
				.replace(/"/g, '\\"')
				.replace(/[\r\n]+/g, ' ')}"`
		: '';

/** Converts the old Tiptap HTML without executing it or retaining active HTML attributes. */
export function legacyNoteMarkdown(note: Pick<Note, 'content' | 'images'>): string {
	const service = new TurndownService({
		headingStyle: 'atx',
		bulletListMarker: '-',
		codeBlockStyle: 'fenced',
		emDelimiter: '*'
	});
	const images = new Set<string>();
	const escape = service.escape.bind(service);
	service.escape = (text) =>
		text
			.split(/(\$\$[\s\S]*?\$\$|\$(?:\\.|[^$\n])+\$|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\])/g)
			.map((part, index) => (index % 2 ? part : escape(part)))
			.join('');
	service.remove(['script', 'style', 'iframe', 'object', 'embed', 'input', 'button']);
	service.addRule('strikethrough', {
		filter: (node) => ['DEL', 'S', 'STRIKE'].includes(node.nodeName),
		replacement: (content) => `~~${content}~~`
	});
	service.addRule('safe-link', {
		filter: 'a',
		replacement: (content, node) => {
			const href = node.getAttribute('href');
			return href
				? `[${content}](${destination(href, false)}${title(node.getAttribute('title'))})`
				: content;
		}
	});
	service.addRule('image', {
		filter: 'img',
		replacement: (_content, node) => {
			const source = node.getAttribute('src');
			if (!source) throw new Error('A legacy note contains an image without a source.');
			const url = destination(source, true);
			images.add(url);
			return `![${label(node.getAttribute('alt') ?? '')}](${url}${title(node.getAttribute('title'))})`;
		}
	});
	service.addRule('task-item', {
		filter: (node) => node.nodeName === 'LI' && node.getAttribute('data-type') === 'taskItem',
		replacement: (content, node) => {
			const checked = node.getAttribute('data-checked') === 'true' ? 'x' : ' ';
			return `- [${checked}] ${content.trim().replace(/\n/g, '\n  ')}\n`;
		}
	});
	// Wrangler may select Turndown's browser export. Supplying an inert DOM node
	// works in either export without relying on a browser's global document.
	let markdown = service.turndown(createDocument(note.content).body);
	const missingImages: string[] = [];
	for (const image of note.images ?? []) {
		const url = destination(image.url, true);
		if (images.has(url)) continue;
		images.add(url);
		missingImages.push(`![${label(image.name)}](${url})`);
	}
	if (missingImages.length) markdown += `${markdown ? '\n\n' : ''}${missingImages.join('\n\n')}`;
	return markdown;
}

export function legacyNoteConcept(note: Note): Concept {
	if (isModernBlogContent(note.content))
		throw new Error('New blog posts cannot migrate as legacy notes.');
	if (!/^[A-Za-z0-9_-]{1,108}$/.test(note.id)) throw new Error('A legacy note has an invalid ID.');
	return {
		id: `legacy-note-${note.id}`,
		title: note.title,
		tags: [...new Set([note.category, ...(note.pinned ? ['pinned'] : [])].filter(Boolean))],
		url: '',
		addedAt: note.created_at,
		updatedAt: note.updated_at,
		notes: { ...emptyNotes('concept'), 'what-it-does': legacyNoteMarkdown(note) }
	};
}
