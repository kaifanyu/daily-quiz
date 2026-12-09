import { z } from 'zod';
import { isStoredFileUrl } from '../stored-file.ts';

export const COLORS = ['yellow', 'cream', 'pink', 'blue', 'green'] as const;
export const MIN_ZOOM = 0.2;
export const MAX_ZOOM = 2;
export const MAX_CARDS = 500;
export const MAX_PINS = 4000;
export const MAX_THREADS = 2000;
export const MAX_WRITING_IMAGES = 20;
export const MAX_CARD_TEXT = 20_000;
export type Point = { x: number; y: number };
export type Bounds = Point & { width: number; height: number };
export type PinAnchor = { id: string; cardId?: string; point: Point };
export type CardKind = 'note' | 'paper' | 'image';

export function safeUrl(value: string): string | null {
	try {
		const url = new URL(value);
		return ['https:', 'http:'].includes(url.protocol) ? url.href : null;
	} catch {
		return null;
	}
}

const coordinate = z.number().finite().min(-1_000_000).max(1_000_000);
const writingImageMime = z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
// New images are stored files referenced by URL; older boards embed base64 data.
const writingImageSchema = z.union([
	z.object({
		name: z.string().max(200),
		mime: writingImageMime,
		url: z.string().max(2000).refine(isStoredFileUrl)
	}),
	z.object({
		name: z.string().max(200),
		mime: writingImageMime,
		data: z
			.string()
			.max(6_000_000)
			.regex(/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/)
	})
]);
const pinSchema = z
	.object({
		id: z.string().min(1).max(100),
		cardId: z.string().min(1).max(100).optional(),
		x: coordinate,
		y: coordinate
	})
	.refine((pin) => !pin.cardId || (pin.x >= 0 && pin.x <= 1 && pin.y >= 0 && pin.y <= 1), {
		message: 'Attached pins must be inside their card'
	});
const cardSchema = z.object({
	id: z.string().min(1).max(100),
	kind: z.enum(['note', 'paper', 'image']),
	x: coordinate,
	y: coordinate,
	width: z.number().min(180).max(1000),
	height: z.number().min(160).max(1200),
	color: z.enum(COLORS),
	showPin: z.boolean().optional(),
	showFrame: z.boolean().optional(),
	pin: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).optional(),
	title: z.string().max(200),
	text: z.string().max(MAX_CARD_TEXT),
	attachments: z
		.record(z.string().regex(/^[a-zA-Z0-9-]{1,100}$/), writingImageSchema)
		.refine((images) => Object.keys(images).length <= MAX_WRITING_IMAGES)
		.optional(),
	url: z
		.string()
		.max(4000)
		.refine((value) => !value || safeUrl(value) !== null),
	image: z
		.string()
		.max(6_000_000)
		.refine(
			(value) =>
				!value ||
				isStoredFileUrl(value) ||
				/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(value)
		)
});
const boardSchema = z
	.object({
		version: z.literal(1),
		name: z.string().max(100),
		cards: z.array(cardSchema).max(MAX_CARDS),
		// Card IDs still identify their original pin, preserving existing boards exactly.
		pins: z.array(pinSchema).max(MAX_PINS).optional(),
		threads: z
			.array(z.object({ id: z.string().min(1).max(100), from: z.string(), to: z.string() }))
			.max(MAX_THREADS),
		camera: z.object({ x: coordinate, y: coordinate, zoom: z.number().min(MIN_ZOOM).max(MAX_ZOOM) })
	})
	.superRefine((board, ctx) => {
		const ids = new Set(board.cards.map((card) => card.id));
		const threadIds = new Set<string>();
		const pairs = new Set<string>();
		if (ids.size !== board.cards.length)
			ctx.addIssue({ code: 'custom', message: 'Duplicate card IDs' });
		const cardIds = new Set(ids);
		for (const pin of board.pins ?? []) {
			if (ids.has(pin.id) || (pin.cardId && !cardIds.has(pin.cardId)))
				ctx.addIssue({ code: 'custom', message: 'Invalid pin' });
			ids.add(pin.id);
		}
		for (const thread of board.threads) {
			const pair = [thread.from, thread.to].sort().join('\0');
			if (
				!ids.has(thread.from) ||
				!ids.has(thread.to) ||
				thread.from === thread.to ||
				threadIds.has(thread.id) ||
				pairs.has(pair)
			) {
				ctx.addIssue({ code: 'custom', message: 'Invalid thread' });
			}
			threadIds.add(thread.id);
			pairs.add(pair);
		}
	});

export type BoardCard = z.infer<typeof cardSchema>;
export type WritingChange = Partial<Pick<BoardCard, 'title' | 'text' | 'color' | 'attachments'>>;
export type Board = z.infer<typeof boardSchema>;
export type Camera = Board['camera'];

export function emptyBoard(): Board {
	return {
		version: 1,
		name: 'Reading board',
		cards: [],
		threads: [],
		camera: { x: 0, y: 0, zoom: 1 }
	};
}

export function parseBoard(value: unknown): Board {
	return boardSchema.parse(value);
}

export function serializeBoardBackup(board: Board): string {
	return JSON.stringify(board, null, 2);
}

export async function readBoardBackup(file: Pick<File, 'text'>): Promise<Board> {
	const text = await file.text();
	return parseBoard(JSON.parse(text.replace(/^\uFEFF/, '')));
}

export function makeCard(kind: CardKind, point: Point): BoardCard {
	return {
		id: crypto.randomUUID(),
		kind,
		x: point.x - 120,
		y: point.y - 110,
		width: 240,
		height: 220,
		color: kind === 'note' ? 'yellow' : 'cream',
		title: '',
		text: '',
		url: '',
		image: '',
		...(kind === 'paper' ? { x: point.x - 210, y: point.y - 190, width: 420, height: 380 } : {})
	};
}

export function pinPoint(card: BoardCard): Point {
	return {
		x: card.x + card.width * (card.pin?.x ?? 0.5),
		y: card.y + (card.pin ? card.height * card.pin.y : 18)
	};
}

export function pinAtPoint(card: BoardCard, point: Point): Point {
	return {
		x: Math.max(0, Math.min(1, (point.x - card.x) / card.width)),
		y: Math.max(0, Math.min(1, (point.y - card.y) / card.height))
	};
}

/** Resolve both the original card pins and independently placed thread pins. */
export function boardPins(board: Board): PinAnchor[] {
	const cards = new Map(board.cards.map((card) => [card.id, card]));
	return [
		...board.cards.map((card) => ({ id: card.id, cardId: card.id, point: pinPoint(card) })),
		...(board.pins ?? []).map((pin) => {
			const card = pin.cardId ? cards.get(pin.cardId) : undefined;
			return {
				id: pin.id,
				cardId: pin.cardId,
				point: card
					? { x: card.x + pin.x * card.width, y: card.y + pin.y * card.height }
					: { x: pin.x, y: pin.y }
			};
		})
	];
}

export function addPin(board: Board, point: Point, cardId?: string): string | null {
	if ((board.pins?.length ?? 0) >= MAX_PINS) return null;
	const card = board.cards.find((card) => card.id === cardId);
	if (cardId && !card) return null;
	const id = crypto.randomUUID();
	board.pins ??= [];
	board.pins.push({
		id,
		...(cardId ? { cardId } : {}),
		...(card ? pinAtPoint(card, point) : clampPoint(point))
	});
	return id;
}

function clampPoint(point: Point): Point {
	return {
		x: Math.max(-1_000_000, Math.min(1_000_000, point.x)),
		y: Math.max(-1_000_000, Math.min(1_000_000, point.y))
	};
}

export function movePin(board: Board, id: string, point: Point) {
	const original = board.cards.find((card) => card.id === id);
	if (original) {
		original.pin = pinAtPoint(original, point);
		return;
	}
	const pin = board.pins?.find((pin) => pin.id === id);
	if (!pin) return;
	const card = board.cards.find((card) => card.id === pin.cardId);
	Object.assign(pin, card ? pinAtPoint(card, point) : clampPoint(point));
}

/** Replace a thread with two segments sharing a reusable junction pin. */
export function splitThread(board: Board, threadId: string, point: Point): string | null {
	const thread = board.threads.find((thread) => thread.id === threadId);
	if (!thread || board.threads.length >= MAX_THREADS) return null;
	const id = addPin(board, point);
	if (!id) return null;
	board.threads.push({ id: crypto.randomUUID(), from: id, to: thread.to });
	thread.to = id;
	return id;
}

export function removeCards(board: Board, ids: string[]) {
	const removed = new Set(ids);
	for (const pin of board.pins ?? []) {
		if (pin.cardId && removed.has(pin.cardId)) removed.add(pin.id);
	}
	board.cards = board.cards.filter((card) => !removed.has(card.id));
	if (board.pins) board.pins = board.pins.filter((pin) => !removed.has(pin.id));
	board.threads = board.threads.filter(
		(thread) => !removed.has(thread.from) && !removed.has(thread.to)
	);
}

export function selectionBox(from: Point, to: Point): Bounds {
	return {
		x: Math.min(from.x, to.x),
		y: Math.min(from.y, to.y),
		width: Math.abs(to.x - from.x),
		height: Math.abs(to.y - from.y)
	};
}

export function cardsInBox(cards: BoardCard[], box: Bounds): string[] {
	return cards
		.filter(
			(card) =>
				card.x <= box.x + box.width &&
				card.x + card.width >= box.x &&
				card.y <= box.y + box.height &&
				card.y + card.height >= box.y
		)
		.map((card) => card.id);
}

export function cardBounds(cards: BoardCard[]) {
	if (!cards.length) return null;
	const x = Math.min(...cards.map((card) => card.x));
	const y = Math.min(...cards.map((card) => card.y));
	return {
		x,
		y,
		width: Math.max(...cards.map((card) => card.x + card.width)) - x,
		height: Math.max(...cards.map((card) => card.y + card.height)) - y
	};
}

export function moveCards(cards: BoardCard[], delta: Point): BoardCard[] {
	if (!cards.length) return [];
	const x = Math.max(
		...cards.map((card) => -1_000_000 - card.x),
		Math.min(delta.x, ...cards.map((card) => 1_000_000 - card.x))
	);
	const y = Math.max(
		...cards.map((card) => -1_000_000 - card.y),
		Math.min(delta.y, ...cards.map((card) => 1_000_000 - card.y))
	);
	return cards.map((card) => ({ ...card, x: card.x + x, y: card.y + y }));
}

/** Scale a selection around its top-left corner, keeping every card within the backup limits. */
export function resizeCards(cards: BoardCard[], scale: number): BoardCard[] {
	const bounds = cardBounds(cards);
	if (!bounds) return [];
	const minimum = Math.max(...cards.flatMap((card) => [180 / card.width, 160 / card.height]));
	const maximum = Math.min(
		...cards.flatMap((card) => [
			1000 / card.width,
			1200 / card.height,
			card.x > bounds.x ? (1_000_000 - bounds.x) / (card.x - bounds.x) : Infinity,
			card.y > bounds.y ? (1_000_000 - bounds.y) / (card.y - bounds.y) : Infinity
		])
	);
	scale = Math.max(minimum, Math.min(maximum, scale));
	return cards.map((card) => ({
		...card,
		x: bounds.x + (card.x - bounds.x) * scale,
		y: bounds.y + (card.y - bounds.y) * scale,
		width: Math.max(180, Math.min(1000, card.width * scale)),
		height: Math.max(160, Math.min(1200, card.height * scale)),
		pin: card.pin ?? { x: 0.5, y: 18 / card.height }
	}));
}

export function threadPath(from: Point, to: Point): string {
	const sag = Math.min(110, Math.hypot(to.x - from.x, to.y - from.y) * 0.16);
	return `M ${from.x} ${from.y} C ${from.x + (to.x - from.x) * 0.25} ${from.y + (to.y - from.y) * 0.4 + sag}, ${from.x + (to.x - from.x) * 0.75} ${from.y + (to.y - from.y) * 0.6 + sag}, ${to.x} ${to.y}`;
}

export function zoomAt(camera: Camera, zoom: number, point: Point, minimumZoom = MIN_ZOOM): Camera {
	zoom = Math.min(MAX_ZOOM, Math.max(minimumZoom, zoom));
	return {
		zoom,
		x: point.x - ((point.x - camera.x) / camera.zoom) * zoom,
		y: point.y - ((point.y - camera.y) / camera.zoom) * zoom
	};
}

export function fitCamera(
	cards: BoardCard[],
	width: number,
	height: number,
	minimumZoom = MIN_ZOOM
): Camera {
	if (!cards.length) return { x: 0, y: 0, zoom: 1 };
	const left = Math.min(...cards.map((card) => card.x));
	const top = Math.min(...cards.map((card) => card.y)) - 24;
	const right = Math.max(...cards.map((card) => card.x + card.width));
	const bottom = Math.max(...cards.map((card) => card.y + card.height));
	const zoom = Math.max(
		minimumZoom,
		Math.min(1, (width - 96) / (right - left), (height - 170) / (bottom - top))
	);
	return {
		zoom,
		x: (width - (right - left) * zoom) / 2 - left * zoom,
		y: (height - 50 - (bottom - top) * zoom) / 2 - top * zoom
	};
}

export function openDatabase(): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const request = indexedDB.open('daily-quiz-corkboard', 1);
		request.onupgradeneeded = () => request.result.createObjectStore('boards');
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
		request.onblocked = () => reject(new Error('Close other board tabs and reload.'));
	});
}

export async function loadBoard(): Promise<Board> {
	const db = await openDatabase();
	try {
		const value = await new Promise<unknown>((resolve, reject) => {
			const request = db.transaction('boards', 'readonly').objectStore('boards').get('reading');
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		return value === undefined ? emptyBoard() : parseBoard(value);
	} finally {
		db.close();
	}
}

export async function saveBoard(board: Board): Promise<void> {
	const db = await openDatabase();
	try {
		await new Promise<void>((resolve, reject) => {
			const transaction = db.transaction('boards', 'readwrite');
			transaction.objectStore('boards').put(board, 'reading');
			transaction.oncomplete = () => resolve();
			transaction.onerror = () => reject(transaction.error);
			transaction.onabort = () => reject(transaction.error);
		});
	} finally {
		db.close();
	}
}
