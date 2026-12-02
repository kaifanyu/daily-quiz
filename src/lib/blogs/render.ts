import { escapeHtml } from '../labbook/editor.ts';
import type { Attachment } from '../labbook/types.ts';
import { blogBlocks, type BlogBlock, type BlogFigure } from './image-layout.ts';

export interface BlogHeading {
	id: string;
	text: string;
	level: number;
}

function plainText(value: string): string {
	return value
		.replace(/<[^>]*>/g, '')
		.replace(
			/&(?:amp|lt|gt|quot|#39);/g,
			(entity) =>
				({ '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" })[entity] ?? entity
		);
}

/** Adds article structure only after the shared renderer has escaped user HTML. */
export function renderBlog(
	markdown: string,
	attachments: Record<string, Attachment> = {},
	imagePositions = false
): { html: string; headings: BlogHeading[]; blocks: BlogBlock[] } {
	const headings: BlogHeading[] = [];
	const ids = new Set<string>();
	const blocks = blogBlocks(markdown, attachments, imagePositions);
	const metadata = (block: BlogBlock) =>
		imagePositions ? ` data-block-start="${block.start}" data-block-end="${block.end}"` : '';
	const figureHtml = (figure: BlogFigure) =>
		`<figure${metadata(figure)}${imagePositions ? ` data-figure-start="${figure.start}"` : ''}>${figure.image}${figure.caption ? `<figcaption>${figure.caption}</figcaption>` : ''}</figure>`;
	const html = blocks
		.map((block) => {
			if (block.kind === 'figure') return figureHtml(block);
			if (block.kind === 'row')
				return `<div class="blog-image-row" data-columns="${block.figures.length}"${metadata(block)}>${block.figures.map(figureHtml).join('')}</div>`;
			let content = block.html.replace(
				/<h([1-6])>([\s\S]*?)<\/h\1>/g,
				(_, rawLevel: string, label: string) => {
					const text = plainText(label);
					const base = `section-${
						text
							.toLowerCase()
							.normalize('NFKD')
							.replace(/[^\p{L}\p{N}]+/gu, '-')
							.replace(/^-|-$/g, '') || 'heading'
					}`;
					let id = base,
						suffix = 1;
					while (ids.has(id)) id = `${base}-${++suffix}`;
					ids.add(id);
					const level = Math.min(6, Math.max(2, Number(rawLevel)));
					headings.push({ id, text, level });
					return `<h${level} id="${escapeHtml(id)}">${label}</h${level}>`;
				}
			);
			content = content.replace(
				/<p>(<img\b[^>]*>)<\/p>(?:<p><em>([\s\S]*?)<\/em><\/p>)?/g,
				(_, image: string, caption: string | undefined) =>
					`<figure>${image}${caption ? `<figcaption>${caption}</figcaption>` : ''}</figure>`
			);
			return imagePositions
				? content.replace(/^<([a-z][a-z0-9]*)\b/, `<$1${metadata(block)}`)
				: content;
		})
		.join('');
	return { html, headings, blocks };
}

export function blogExcerpt(markdown: string): string {
	return markdown
		.replace(/^:::images\s*$|^:::\s*$/gm, '')
		.replace(/```[\s\S]*?```|\$\$[\s\S]*?\$\$/g, '')
		.replace(
			/!\[[^\]\n]*\]\((?:<[^>\n]+>|[^\s)]+)(?:\s+"(?:\\.|[^"\\])*")?\)(?:\{width=\d{1,4}\})?/g,
			''
		)
		.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
		.replace(/[*_#>`]/g, '')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, 180);
}

export function readingMinutes(markdown: string): number {
	return Math.max(1, Math.ceil(markdown.trim().split(/\s+/).filter(Boolean).length / 220));
}
