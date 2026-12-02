import { emptyLibrary, normalizeLibrary } from '../labbook/model.ts';
import type { Attachment } from '../labbook/types.ts';

export const MAX_BLOG_BYTES = 50 * 1024 * 1024;
export interface BlogDocument {
	format: 'labbook-blog';
	version: 1;
	markdown: string;
	description: string;
	author: string;
	attachments: Record<string, Attachment>;
}

export function emptyBlogDocument(): BlogDocument {
	return {
		format: 'labbook-blog',
		version: 1,
		markdown: '',
		description: '',
		author: '',
		attachments: {}
	};
}

export function validateBlogDocument(value: unknown): BlogDocument {
	if (!value || typeof value !== 'object' || Array.isArray(value))
		throw new Error('Invalid blog document.');
	const doc = value as Record<string, unknown>;
	if (doc.format !== 'labbook-blog' || doc.version !== 1)
		throw new Error('Unsupported blog format.');
	for (const [field, limit] of [
		['markdown', 2000000],
		['description', 1000],
		['author', 200]
	] as const) {
		if (typeof doc[field] !== 'string' || doc[field].length > limit)
			throw new Error(`Blog ${field} is invalid or too long.`);
	}
	const attachments = normalizeLibrary({ ...emptyLibrary(), attachments: doc.attachments }).state
		.attachments;
	return {
		format: 'labbook-blog',
		version: 1,
		markdown: doc.markdown as string,
		description: doc.description as string,
		author: doc.author as string,
		attachments
	};
}

export function isBlogContent(content: string): boolean {
	try {
		const value = JSON.parse(blogMetadataJSON(content));
		return value?.format === 'labbook-blog';
	} catch {
		return false;
	}
}

/** Canonical documents put attachments last. Index/detection never needs their bytes. */
function blogMetadataJSON(content: string): string {
	const boundary = content.indexOf(',"attachments":{');
	return boundary < 0 ? content : `${content.slice(0, boundary)},"attachments":{}}`;
}

export function parseBlogSummary(content: string): BlogDocument {
	try {
		return parseBlogContent(blogMetadataJSON(content));
	} catch {
		// Imports may use a different property order; retain support for those.
		return parseBlogContent(content);
	}
}

export function parseBlogContent(content: string): BlogDocument {
	let value: unknown;
	try {
		value = JSON.parse(content);
	} catch {
		// Older rows contain plain Markdown, including text that resembles JSON.
	}
	if (value && typeof value === 'object' && 'format' in value && value.format === 'labbook-blog')
		return validateBlogDocument(value);
	// Older rows remain readable until their explicit migration completes.
	return { ...emptyBlogDocument(), markdown: content };
}

export function serializeBlogContent(document: BlogDocument): string {
	return serializeValidatedBlogContent(validateBlogDocument(document));
}

/** Only for documents assembled from an already validated base and validated changes. */
export function serializeValidatedBlogContent(document: BlogDocument): string {
	const result = JSON.stringify(document);
	if (new TextEncoder().encode(result).byteLength > MAX_BLOG_BYTES)
		throw new Error('A blog post must be smaller than 50 MB.');
	return result;
}
