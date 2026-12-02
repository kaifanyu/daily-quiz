import { renderMarkdown, type MarkdownBlock } from '../labbook/editor.ts';
import type { Attachment } from '../labbook/types.ts';

export type BlogFigure = MarkdownBlock & { kind: 'figure'; image: string; caption?: string };
export type BlogBlock =
	| (MarkdownBlock & { kind: 'text' })
	| BlogFigure
	| (MarkdownBlock & { kind: 'row'; figures: BlogFigure[] });
export type ImagePlacement = 'before' | 'after' | 'beside-before' | 'beside-after';
export type ImageLayoutAction =
	| { kind: 'move'; source: number; target: number; placement: ImagePlacement }
	| { kind: 'step'; source: number; direction: -1 | 1 }
	| { kind: 'group'; source: number; direction: -1 | 1 }
	| { kind: 'detach'; source: number };
export type ImageLayoutChange = { markdown: string; selected: number };
const MAX_ROW_IMAGES = 3;

export function figuresIn(block: BlogBlock): BlogFigure[] {
	return block.kind === 'row' ? block.figures : block.kind === 'figure' ? [block] : [];
}

/** Use the actual Markdown parser so code, equations and nested text are never movable figures. */
export function blogBlocks(
	source: string,
	attachments: Record<string, Attachment> = {},
	positions = false
): BlogBlock[] {
	const parsed: MarkdownBlock[] = [];
	renderMarkdown(source, attachments, positions, (block) => parsed.push(block));
	const blocks: BlogBlock[] = [];
	for (let index = 0; index < parsed.length; index++) {
		const block = parsed[index];
		const image = /^<p>(<img\b[^>]*>)<\/p>$/.exec(block.html);
		if (!image) {
			blocks.push({ ...block, kind: 'text' });
			continue;
		}
		const next = parsed[index + 1];
		const captionSource = next ? source.slice(next.start, next.end).trim() : '';
		const caption =
			next?.html.startsWith('<p>') && !/^(?:\*\*|__)/.test(captionSource)
				? /^([*_])([\s\S]+)\1$/.exec(captionSource)
				: null;
		blocks.push({
			...block,
			end: caption ? next.end : block.end,
			kind: 'figure',
			image: image[1],
			caption: caption
				? renderMarkdown(caption[2], attachments).replace(/^<p>|<\/p>$/g, '')
				: undefined
		});
		if (caption) index++;
	}
	const grouped: BlogBlock[] = [];
	for (let index = 0; index < blocks.length; index++) {
		const block = blocks[index];
		if (block.kind === 'text' && block.html === '<p>:::images</p>') {
			const figures: BlogFigure[] = [];
			let end = index + 1;
			while (blocks[end]?.kind === 'figure') figures.push(blocks[end++] as BlogFigure);
			const closing = blocks[end];
			if (
				figures.length > 0 &&
				figures.length <= MAX_ROW_IMAGES &&
				closing?.kind === 'text' &&
				closing.html === '<p>:::</p>'
			) {
				grouped.push({ kind: 'row', start: block.start, end: closing.end, html: '', figures });
				index = end;
				continue;
			}
		}
		grouped.push(block);
	}
	return grouped;
}

type Edit = { start: number; end: number; text: string; selected?: number };

/** All edits are applied to original ranges. Only the moved figures and their row markers change. */
export function arrangeBlogImage(
	source: string,
	blocks: BlogBlock[],
	action: ImageLayoutAction
): ImageLayoutChange | null {
	const ownerIndex = blocks.findIndex((block) =>
		figuresIn(block).some((figure) => figure.start === action.source)
	);
	if (ownerIndex < 0) return null;
	const owner = blocks[ownerIndex];
	const members = figuresIn(owner);
	const figureIndex = members.findIndex((figure) => figure.start === action.source);
	const selected = members[figureIndex];
	const newline = source.includes('\r\n') ? '\r\n' : '\n';
	const gap = newline + newline;
	const raw = (block: MarkdownBlock) => source.slice(block.start, block.end);
	const pack = (figures: BlogFigure[]): Pick<Edit, 'text' | 'selected'> => {
		let text = figures.length > 1 ? `:::images${gap}` : '';
		let position: number | undefined;
		for (const [index, figure] of figures.entries()) {
			if (index) text += gap;
			if (figure === selected) position = text.length;
			text += raw(figure);
		}
		if (figures.length > 1) text += `${gap}:::`;
		return { text, selected: position };
	};
	const apply = (edits: Edit[]): ImageLayoutChange | null => {
		const ordered = edits.toSorted((a, b) => a.start - b.start);
		let markdown = '',
			cursor = 0,
			selection = -1;
		for (const edit of ordered) {
			if (edit.start < cursor) return null;
			markdown += source.slice(cursor, edit.start);
			if (edit.selected !== undefined) selection = markdown.length + edit.selected;
			markdown += edit.text;
			cursor = edit.end;
		}
		markdown += source.slice(cursor);
		return selection >= 0 && markdown !== source ? { markdown, selected: selection } : null;
	};
	const erase = (block: BlogBlock): Edit => ({
		start: block.start,
		end: blocks[blocks.indexOf(block) + 1]?.start ?? block.end,
		text: ''
	});
	const remove = (): Edit => {
		const remaining = members.filter((figure) => figure !== selected);
		return remaining.length ? { ...owner, ...pack(remaining) } : erase(owner);
	};
	if (action.kind === 'detach') {
		if (owner.kind !== 'row') return null;
		const before = pack(members.slice(0, figureIndex)).text;
		const after = pack(members.slice(figureIndex + 1)).text;
		const prefix = before ? before + gap : '';
		return apply([
			{
				...owner,
				text: prefix + raw(selected) + (after ? gap + after : ''),
				selected: prefix.length
			}
		]);
	}
	if (action.kind === 'group') {
		let targetIndex = ownerIndex + action.direction;
		while (blocks[targetIndex]?.kind === 'text') targetIndex += action.direction;
		const target = blocks[targetIndex];
		if (!target) return null;
		const group =
			action.direction < 0
				? [...figuresIn(target), ...members]
				: [...members, ...figuresIn(target)];
		if (group.length > MAX_ROW_IMAGES) return null;
		const first = action.direction < 0 ? target : owner;
		const last = action.direction < 0 ? owner : target;
		return apply([{ ...first, ...pack(group) }, erase(last)]);
	}
	if (action.kind === 'step') {
		const neighbor = members[figureIndex + action.direction];
		if (neighbor)
			return arrangeBlogImage(source, blocks, {
				kind: 'move',
				source: action.source,
				target: neighbor.start,
				placement: action.direction < 0 ? 'beside-before' : 'beside-after'
			});
		const target = blocks[ownerIndex + action.direction];
		return target
			? arrangeBlogImage(source, blocks, {
					kind: 'move',
					source: action.source,
					target: target.start,
					placement: action.direction < 0 ? 'before' : 'after'
				})
			: null;
	}
	if (action.source === action.target) return null;
	const target = blocks.find(
		(block) =>
			block.start === action.target ||
			figuresIn(block).some((figure) => figure.start === action.target)
	);
	if (!target) return null;
	if (action.placement.startsWith('beside-')) {
		const targets = figuresIn(target).filter((figure) => figure !== selected);
		if (!targets.length || targets.length >= MAX_ROW_IMAGES) return null;
		const at = targets.findIndex((figure) => figure.start === action.target);
		if (at < 0) return null;
		targets.splice(at + (action.placement === 'beside-after' ? 1 : 0), 0, selected);
		return apply(
			target === owner
				? [{ ...target, ...pack(targets) }]
				: [remove(), { ...target, ...pack(targets) }]
		);
	}
	const remaining =
		target === owner ? pack(members.filter((figure) => figure !== selected)).text : raw(target);
	if (!remaining) return null;
	const before = action.placement === 'before';
	const insertion = {
		...target,
		text: before ? raw(selected) + gap + remaining : remaining + gap + raw(selected),
		selected: before ? 0 : remaining.length + gap.length
	};
	return apply(target === owner ? [insertion] : [remove(), insertion]);
}
