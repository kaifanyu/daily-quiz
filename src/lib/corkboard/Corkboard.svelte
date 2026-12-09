<script lang="ts">
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import { SvelteMap } from 'svelte/reactivity';
	import Icon from './Icon.svelte';
	import WritingCard from './WritingCard.svelte';
	import MarkdownContent from './MarkdownContent.svelte';
	import { loadKatex } from '$lib/labbook/editor';
	import { boardContent, MAX_BOARD_BYTES, type PublishedBoard } from './published';
	import { loadWebsiteDraft, saveWebsiteDraft } from './draft';
	import {
		COLORS,
		MAX_CARDS,
		MAX_PINS,
		MAX_THREADS,
		MAX_ZOOM,
		MIN_ZOOM,
		cardBounds,
		addPin,
		boardPins,
		cardsInBox,
		emptyBoard,
		fitCamera,
		loadBoard,
		makeCard,
		moveCards,
		movePin,
		readBoardBackup,
		resizeCards,
		removeCards,
		safeUrl,
		serializeBoardBackup,
		selectionBox,
		splitThread,
		threadPath,
		zoomAt,
		type Board,
		type BoardCard,
		type CardKind,
		type PinAnchor,
		type WritingChange,
		type Point
	} from './board';
	import { storeDataUrl } from '$lib/stored-file';
	import './corkboard.css';
	let {
		published,
		boardId = 'default',
		loadError = ''
	}: { published: PublishedBoard | null; boardId?: string; loadError?: string } = $props();
	// Keep queued/unmount saves tied to this editor even as route props are replaced.
	// svelte-ignore state_referenced_locally
	const draftId = boardId;
	// This editor is remounted when the route's published revision changes.
	// svelte-ignore state_referenced_locally
	let revision = $state(published?.revision ?? 0);
	// svelte-ignore state_referenced_locally
	let websiteRevision = published?.revision ?? 0;
	// svelte-ignore state_referenced_locally
	let publishedContent = $state(published ? boardContent(published.board) : '');
	let websiteSaving = $state(false);
	let websiteError = $state('');
	let recovery = $state<PublishedBoard | null>(null);
	let preserveRecovery = false;

	type Tool = 'select' | 'hand' | 'note' | 'thread';
	type Gesture = {
		kind: 'pan' | 'move' | 'resize' | 'thread' | 'pin' | 'marquee';
		pointer: number;
		start: Point;
		origin: Point;
		before: Board;
		cardId?: string;
		pinId?: string;
		cardIds: string[];
		additive: boolean;
		moved: boolean;
	};
	// svelte-ignore state_referenced_locally
	let board = $state<Board>(published ? structuredClone(published.board) : emptyBoard());
	const websiteDirty = $derived(boardContent(board) !== publishedContent);
	let loaded = $state(false);
	let status = $state('Loading board…');
	let error = $state('');
	let tool = $state<Tool>('select');
	let selectedIds = $state<string[]>([]);
	let selectedThread = $state<string | null>(null);
	let selectedPin = $state<string | null>(null);
	let connectFrom = $state<string | null>(null);
	let pointer = $state<Point>({ x: 0, y: 0 });
	let gesture = $state<Gesture | null>(null);
	let spaceHeld = $state(false);
	let past = $state.raw<Board[]>([]);
	let future = $state.raw<Board[]>([]);
	let editorId = $state<string | null>(null);
	let writingId = $state<string | null>(null);
	let mathReady = $state(false);
	let draft = $state({
		title: '',
		text: '',
		url: '',
		color: 'yellow' as BoardCard['color'],
		showPin: true,
		showFrame: true
	});
	let helpOpen = $state(false);
	let importing = $state(false);
	let viewport: HTMLDivElement;
	let imageInput: HTMLInputElement;
	let importInput: HTMLInputElement;
	let saveQueue = Promise.resolve();
	let saveVersion = 0;
	let wheelTimer: ReturnType<typeof setTimeout> | undefined;
	let writingTimer: ReturnType<typeof setTimeout> | undefined;
	let writingBatchId: string | null = null;
	let disposed = false;
	const touches = new SvelteMap<number, Point>();
	let pinch: { distance: number; center: Point; camera: Board['camera'] } | null = null;
	let dragCompleted = false;

	const selectedCards = $derived(board.cards.filter((card) => selectedIds.includes(card.id)));
	const selectedCard = $derived(selectedCards.length === 1 ? selectedCards[0] : undefined);
	const selectionBounds = $derived(selectedCards.length > 1 ? cardBounds(selectedCards) : null);
	const editingCard = $derived(board.cards.find((card) => card.id === editorId));
	const cardMap = $derived(new Map(board.cards.map((card) => [card.id, card])));
	const pins = $derived(boardPins(board));
	const pinMap = $derived(new Map(pins.map((pin) => [pin.id, pin])));
	const sourcePin = $derived(connectFrom ? pinMap.get(connectFrom) : undefined);
	const marquee = $derived(
		gesture?.kind === 'marquee' && gesture.moved ? selectionBox(gesture.origin, pointer) : null
	);
	const removablePin = $derived(board.pins?.some((pin) => pin.id === selectedPin) ?? false);
	const hint = $derived(
		connectFrom
			? 'Click a pin, card, or thread to connect. Esc to cancel.'
			: tool === 'thread'
				? 'Click a card to place a pin · Connect to any pin, card, or thread'
				: tool === 'note'
					? 'Click the cork or press Enter to place a note.'
					: tool === 'hand'
						? 'Drag or use the arrow keys to move around the board.'
						: selectedCards.length > 1
							? `${selectedCards.length} items selected · Drag any item to move · Drag the corner to resize`
							: 'Drag empty cork to select · Shift adds items · Right-drag to pan'
	);

	function snapshot(): Board {
		return $state.snapshot(board);
	}
	function persist() {
		if (!loaded) return;
		const value = snapshot();
		const baseRevision = revision;
		const version = ++saveVersion;
		status = 'Saving…';
		saveQueue = saveQueue
			.catch(() => {})
			.then(() => {
				// Coalesce typing while an earlier IndexedDB write is still in flight.
				if (version === saveVersion && !preserveRecovery)
					return saveWebsiteDraft({ revision: baseRevision, board: value }, draftId);
			})
			.then(() => {
				if (!disposed && version === saveVersion) status = 'Saved in this browser';
			})
			.catch(() => {
				if (!disposed) {
					status = 'Not saved';
					error = 'Your browser could not save this board. Export a backup to keep your changes.';
				}
			});
	}
	function remember(before: Board) {
		preserveRecovery = false;
		past = [...past.slice(-29), before];
		future = [];
		persist();
	}
	function commit(change: () => void) {
		if (!loaded) return;
		endWritingBatch();
		const before = snapshot();
		change();
		remember(before);
	}
	function undo() {
		if (!past.length || editorId) return;
		finishWriting();
		future = [...future, snapshot()];
		board = past[past.length - 1];
		past = past.slice(0, -1);
		clearSelection();
		persist();
	}
	function redo() {
		if (!future.length || editorId) return;
		finishWriting();
		past = [...past, snapshot()];
		board = future[future.length - 1];
		future = future.slice(0, -1);
		clearSelection();
		persist();
	}
	function clearSelection() {
		finishWriting();
		selectedIds = [];
		selectedThread = null;
		selectedPin = null;
		connectFrom = null;
	}
	function chooseTool(value: Tool) {
		finishWriting();
		tool = value;
		connectFrom = null;
		editorId = null;
		helpOpen = false;
		viewport?.focus();
	}
	function localPoint(event: { clientX: number; clientY: number }): Point {
		const rect = viewport.getBoundingClientRect();
		return { x: event.clientX - rect.left, y: event.clientY - rect.top };
	}
	function worldPoint(point: Point): Point {
		return {
			x: (point.x - board.camera.x) / board.camera.zoom,
			y: (point.y - board.camera.y) / board.camera.zoom
		};
	}
	function centerPoint(): Point {
		return worldPoint({ x: viewport.clientWidth / 2, y: viewport.clientHeight / 2 - 24 });
	}
	function cardName(card: BoardCard): string {
		return (
			card.title ||
			(card.kind === 'paper'
				? 'Untitled writing'
				: card.kind === 'image'
					? 'Image'
					: 'Untitled note')
		);
	}
	function pinName(pin: PinAnchor): string {
		const card = pin.cardId ? cardMap.get(pin.cardId) : undefined;
		if (!card) return 'Thread junction';
		const index = pins
			.filter((item) => item.cardId === card.id)
			.findIndex((item) => item.id === pin.id);
		return `${cardName(card)}, pin ${index + 1}`;
	}

	function endWritingBatch() {
		clearTimeout(writingTimer);
		writingBatchId = null;
	}
	function finishWriting() {
		endWritingBatch();
		writingId = null;
	}
	function updateWriting(id: string, change: WritingChange) {
		const card = board.cards.find((item) => item.id === id);
		if (!loaded || !card || id !== writingId) return;
		if (!Object.entries(change).some(([key, value]) => card[key as keyof WritingChange] !== value))
			return;
		// One undo step per typing burst; persist each input so closing the editor loses nothing.
		if (writingBatchId !== id) {
			past = [...past.slice(-29), snapshot()];
			writingBatchId = id;
		}
		future = [];
		preserveRecovery = false;
		Object.assign(card, change);
		persist();
		clearTimeout(writingTimer);
		writingTimer = setTimeout(endWritingBatch, 700);
	}
	function editCard(card: BoardCard) {
		finishWriting();
		selectedIds = [card.id];
		selectedThread = null;
		connectFrom = null;
		tool = 'select';
		helpOpen = false;
		if (card.kind !== 'image') {
			editorId = null;
			writingId = card.id;
			// Keep the on-card editor reachable on small screens and when zoomed far out.
			const zoom = Math.max(
				MIN_ZOOM,
				Math.min(
					1,
					(viewport.clientWidth - 40) / card.width,
					(viewport.clientHeight - 160) / card.height
				)
			);
			const left = card.x * board.camera.zoom + board.camera.x;
			const top = card.y * board.camera.zoom + board.camera.y;
			if (
				board.camera.zoom < zoom ||
				left < 16 ||
				top < 64 ||
				left + card.width * board.camera.zoom > viewport.clientWidth - 16 ||
				top + card.height * board.camera.zoom > viewport.clientHeight - 96
			) {
				board.camera = {
					zoom,
					x: (viewport.clientWidth - card.width * zoom) / 2 - card.x * zoom,
					y: (viewport.clientHeight - 32 - card.height * zoom) / 2 - card.y * zoom
				};
				persist();
			}
			return;
		}
		draft = {
			title: card.title,
			text: card.text,
			url: card.url,
			color: card.color,
			showPin: card.showPin !== false,
			showFrame: card.showFrame !== false
		};
		editorId = card.id;
	}
	function closeEditor() {
		editorId = null;
		viewport?.focus();
	}
	function saveEdit(event: SubmitEvent) {
		event.preventDefault();
		const card = board.cards.find((item) => item.id === editorId);
		if (!card) return;
		if (draft.url.trim() && !safeUrl(draft.url.trim())) {
			error = 'Use a complete paper link beginning with https:// or http://.';
			return;
		}
		commit(() => Object.assign(card, draft, { url: draft.url.trim() }));
		closeEditor();
	}
	function addCard(kind: CardKind, point = centerPoint()) {
		if (!loaded) return;
		if (board.cards.length >= MAX_CARDS) {
			error =
				'This board is full (500 cards). Export a backup and remove a few cards to make room.';
			return;
		}
		const card = makeCard(kind, point);
		commit(() => {
			board.cards.push(card);
		});
		void editCard(card);
	}
	function connect(to: string, before?: Board) {
		if (!loaded || !pinMap.has(to)) return;
		if (!connectFrom) {
			connectFrom = to;
			selectedIds = [];
			selectedThread = null;
			selectedPin = to;
			if (before) remember(before);
			return;
		}
		if (connectFrom === to) {
			connectFrom = null;
			selectedPin = null;
			return;
		}
		const from = connectFrom;
		if (
			!board.threads.some(
				(thread) =>
					(thread.from === from && thread.to === to) || (thread.from === to && thread.to === from)
			)
		) {
			if (board.threads.length >= MAX_THREADS) {
				error = 'This board has reached its 2,000-thread limit.';
				connectFrom = null;
				return;
			}
			const previous = before ?? snapshot();
			board.threads.push({ id: crypto.randomUUID(), from, to });
			remember(previous);
		}
		connectFrom = null;
		selectedPin = null;
	}
	function placePin(point: Point, cardId?: string): string | null {
		if ((board.pins?.length ?? 0) >= MAX_PINS) {
			error = 'This board has reached its 4,000-pin limit. Remove a pin to add another.';
			return null;
		}
		let id: string | null = null;
		commit(() => {
			id = addPin(board, point, cardId);
		});
		return id;
	}
	function connectTarget(target: Element | null, point: Point) {
		if (target?.closest('[data-chrome]')) return;
		const element = target?.closest<HTMLElement>('[data-pin], [data-card], [data-thread]');
		let id = element?.dataset.pin ?? null;
		const before = id ? undefined : snapshot();
		if (!id && (board.pins?.length ?? 0) >= MAX_PINS) {
			error = 'This board has reached its 4,000-pin limit.';
			return;
		}
		if (connectFrom && board.threads.length >= MAX_THREADS) {
			error = 'This board has reached its 2,000-thread limit.';
			return;
		}
		if (!id && element?.dataset.thread) {
			// Splitting adds one segment; completing a connection needs another.
			if (board.threads.length + (connectFrom ? 2 : 1) > MAX_THREADS) {
				error = 'This board has reached its 2,000-thread limit.';
				return;
			}
			id = splitThread(board, element.dataset.thread, point);
		} else if (!id) id = addPin(board, point, element?.dataset.card);
		if (id) {
			pointer = point;
			connect(id, before);
		}
	}
	function addSelectedPin() {
		if (!selectedCard) return;
		const card = selectedCard;
		const count = board.pins?.filter((pin) => pin.cardId === card.id).length ?? 0;
		const point = {
			x: card.x + card.width * (0.2 + (count % 4) * 0.2),
			y: card.y + card.height * 0.8
		};
		const id = placePin(point, card.id);
		if (id) {
			chooseTool('thread');
			pointer = point;
			connect(id);
		}
	}
	function removeSelected() {
		if (!selectedIds.length && !selectedThread && !removablePin) return;
		commit(() => {
			if (selectedIds.length) {
				removeCards(board, selectedIds);
			} else if (removablePin) {
				board.pins = board.pins?.filter((pin) => pin.id !== selectedPin);
				board.threads = board.threads.filter(
					(thread) => thread.from !== selectedPin && thread.to !== selectedPin
				);
			} else board.threads = board.threads.filter((thread) => thread.id !== selectedThread);
		});
		clearSelection();
		editorId = null;
	}
	function duplicate() {
		if (!selectedCard || board.cards.length >= MAX_CARDS) return;
		finishWriting();
		const copiedPins = (board.pins ?? []).filter((pin) => pin.cardId === selectedCard?.id);
		if ((board.pins?.length ?? 0) + copiedPins.length > MAX_PINS) {
			error = 'There is no room for this card’s pins. Remove a pin before duplicating it.';
			return;
		}
		const card = {
			...$state.snapshot(selectedCard),
			id: crypto.randomUUID(),
			x: selectedCard.x + 32,
			y: selectedCard.y + 32
		};
		commit(() => {
			board.cards.push(card);
			if (copiedPins.length) {
				board.pins ??= [];
				board.pins.push(
					...copiedPins.map((pin) => ({
						...pin,
						id: crypto.randomUUID(),
						cardId: card.id
					}))
				);
			}
		});
		selectedIds = [card.id];
	}
	function applyCards(cards: BoardCard[]) {
		const replacements = new Map(cards.map((card) => [card.id, card]));
		board.cards = board.cards.map((card) => replacements.get(card.id) ?? card);
	}
	function nudgeSelection(event: KeyboardEvent) {
		const amount = event.shiftKey ? 20 : 5;
		commit(() =>
			applyCards(
				moveCards(selectedCards, {
					x: event.key === 'ArrowLeft' ? -amount : event.key === 'ArrowRight' ? amount : 0,
					y: event.key === 'ArrowUp' ? -amount : event.key === 'ArrowDown' ? amount : 0
				})
			)
		);
	}
	function zoom(
		factor: number,
		point = { x: viewport.clientWidth / 2, y: viewport.clientHeight / 2 }
	) {
		board.camera = zoomAt(board.camera, board.camera.zoom * factor, point);
	}
	function zoomButton(factor: number) {
		zoom(factor);
		persist();
	}
	function fit() {
		board.camera = fitCamera(board.cards, viewport.clientWidth, viewport.clientHeight);
		persist();
	}
	function onWheel(event: WheelEvent) {
		if (!loaded || (event.target as Element).closest('[data-chrome]')) return;
		event.preventDefault();
		if (gesture) return;
		if (event.shiftKey) {
			board.camera.x -= event.deltaX || event.deltaY;
			board.camera.y -= event.deltaX ? event.deltaY : 0;
		} else zoom(Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.002)), localPoint(event));
		clearTimeout(wheelTimer);
		wheelTimer = setTimeout(persist, 180);
	}
	function startGesture(
		event: PointerEvent,
		kind: Gesture['kind'],
		card?: BoardCard,
		pin?: PinAnchor
	) {
		if (!loaded || ![0, 1, 2].includes(event.button)) return;
		if (event.button === 2) kind = 'pan';
		endWritingBatch();
		if (kind !== 'pan' && card?.id !== writingId) finishWriting();
		if (kind !== 'move') event.preventDefault();
		event.stopPropagation();
		dragCompleted = false;
		if (event.pointerType === 'touch') {
			touches.set(event.pointerId, localPoint(event));
			if (touches.size === 2) {
				startPinch(event);
				return;
			}
		}
		const before = snapshot();
		if (kind === 'move') {
			if (card && !selectedIds.includes(card.id)) selectedIds = [card.id];
			selectedThread = null;
			selectedPin = null;
			connectFrom = null;
			// Keep the selected cards together in the stacking order.
			board.cards = [
				...board.cards.filter((item) => !selectedIds.includes(item.id)),
				...selectedCards
			];
		}
		if (kind === 'pin') {
			connectFrom = null;
			selectedPin = pin?.id ?? null;
			selectedIds = [];
			selectedThread = null;
		}
		gesture = {
			kind,
			pointer: event.pointerId,
			start: localPoint(event),
			origin:
				kind === 'pan'
					? { x: board.camera.x, y: board.camera.y }
					: kind === 'resize' && card
						? { x: card.width, y: card.height }
						: kind === 'pin' && pin
							? pin.point
							: kind === 'marquee'
								? worldPoint(localPoint(event))
								: card
									? { x: card.x, y: card.y }
									: { x: 0, y: 0 },
			before,
			cardId: card?.id,
			pinId: pin?.id,
			cardIds: [...selectedIds],
			additive: event.shiftKey,
			moved: false
		};
		// Preserve native clicks and double-clicks until the card actually moves.
		if (kind !== 'move') viewport.setPointerCapture(event.pointerId);
	}
	function startPinch(event: PointerEvent) {
		const [a, b] = [...touches.values()];
		pinch = {
			distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
			center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
			camera: { ...board.camera }
		};
		if (gesture?.moved && ['move', 'resize', 'pin'].includes(gesture.kind))
			remember(gesture.before);
		gesture = null;
		connectFrom = null;
		viewport.setPointerCapture(event.pointerId);
	}
	function canvasDown(event: PointerEvent) {
		if (
			!loaded ||
			![0, 1, 2].includes(event.button) ||
			(event.target as Element).closest('[data-chrome], [data-card], [data-pin], [data-thread]')
		)
			return;
		viewport.focus();
		if (event.pointerType === 'touch') {
			touches.set(event.pointerId, localPoint(event));
			if (touches.size === 2) {
				startPinch(event);
				return;
			}
		}
		if (tool === 'note' && !spaceHeld && event.button === 0) {
			addCard('note', worldPoint(localPoint(event)));
			return;
		}
		if (tool === 'hand' || spaceHeld || event.button === 1 || event.button === 2) {
			startGesture(event, 'pan');
		} else if (tool === 'thread' || connectFrom) {
			connectTarget(event.target as Element, worldPoint(localPoint(event)));
		} else {
			startGesture(event, 'marquee');
			if (!event.shiftKey) selectedIds = [];
			selectedThread = null;
			selectedPin = null;
		}
	}
	function cardDown(event: PointerEvent, card: BoardCard) {
		dragCompleted = false;
		if (tool === 'hand' || spaceHeld || event.button === 1 || event.button === 2) {
			startGesture(event, 'pan');
			return;
		}
		if (tool === 'thread' || connectFrom) {
			event.stopPropagation();
			return;
		}
		if (event.shiftKey && event.button === 0) {
			event.stopPropagation();
			selectedIds = selectedIds.includes(card.id)
				? selectedIds.filter((id) => id !== card.id)
				: [...selectedIds, card.id];
			selectedThread = null;
			connectFrom = null;
			return;
		}
		startGesture(event, 'move', card);
	}
	function cardClick(event: MouseEvent, card: BoardCard) {
		if (dragCompleted) {
			dragCompleted = false;
			return;
		}
		if (tool === 'thread' || connectFrom) {
			connectTarget(
				event.currentTarget as Element,
				event.detail === 0
					? { x: card.x + card.width / 2, y: card.y + card.height / 2 }
					: worldPoint(localPoint(event))
			);
			return;
		}
		if (event.shiftKey || tool === 'hand' || spaceHeld) return;
		if (!selectedIds.includes(card.id)) selectedIds = [card.id];
		selectedThread = null;
		selectedPin = null;
	}
	function pinDown(event: PointerEvent, pin: PinAnchor) {
		if (spaceHeld || tool === 'hand' || event.button === 1 || event.button === 2) {
			startGesture(event, 'pan');
			return;
		}
		startGesture(event, tool === 'thread' || connectFrom ? 'thread' : 'pin', undefined, pin);
		pointer = pin.point;
	}
	function pointerMove(event: PointerEvent) {
		const point = localPoint(event);
		pointer = worldPoint(point);
		if (touches.has(event.pointerId)) touches.set(event.pointerId, point);
		if (pinch && touches.size === 2) {
			const [a, b] = [...touches.values()];
			const center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
			const camera = zoomAt(
				pinch.camera,
				(pinch.camera.zoom * Math.hypot(a.x - b.x, a.y - b.y)) / pinch.distance,
				pinch.center
			);
			board.camera = {
				...camera,
				x: camera.x + center.x - pinch.center.x,
				y: camera.y + center.y - pinch.center.y
			};
			return;
		}
		if (!gesture || gesture.pointer !== event.pointerId) return;
		const dx = point.x - gesture.start.x,
			dy = point.y - gesture.start.y;
		if (!gesture.moved && Math.hypot(dx, dy) < 4) return;
		if (!gesture.moved && gesture.kind === 'move') viewport.setPointerCapture(event.pointerId);
		gesture.moved = true;
		if (gesture.kind === 'marquee') {
			const hits = cardsInBox(board.cards, selectionBox(gesture.origin, pointer));
			selectedIds = [...new Set([...(gesture.additive ? gesture.cardIds : []), ...hits])];
			return;
		}
		if (gesture.kind === 'pan') {
			board.camera.x = gesture.origin.x + dx;
			board.camera.y = gesture.origin.y + dy;
		}
		if (gesture.kind === 'thread') connectFrom = gesture.pinId ?? null;
		const card = board.cards.find((item) => item.id === gesture?.cardId);
		const originals = gesture.before.cards.filter((item) => gesture?.cardIds.includes(item.id));
		if (gesture.kind === 'move') {
			applyCards(moveCards(originals, { x: dx / board.camera.zoom, y: dy / board.camera.zoom }));
		}
		if (card && gesture.kind === 'resize') {
			card.width = Math.min(1000, Math.max(180, gesture.origin.x + dx / board.camera.zoom));
			card.height = Math.min(1200, Math.max(160, gesture.origin.y + dy / board.camera.zoom));
		} else if (gesture.kind === 'resize') {
			const bounds = cardBounds(originals);
			if (bounds)
				applyCards(
					resizeCards(
						originals,
						1 +
							(bounds.width * dx + bounds.height * dy) /
								(board.camera.zoom * (bounds.width ** 2 + bounds.height ** 2))
					)
				);
		}
		if (gesture.pinId && gesture.kind === 'pin') {
			movePin(board, gesture.pinId, {
				x: gesture.origin.x + dx / board.camera.zoom,
				y: gesture.origin.y + dy / board.camera.zoom
			});
		}
	}
	function pointerUp(event: PointerEvent) {
		touches.delete(event.pointerId);
		if (viewport.hasPointerCapture(event.pointerId))
			viewport.releasePointerCapture(event.pointerId);
		if (pinch) {
			if (touches.size < 2) {
				pinch = null;
				persist();
			}
			return;
		}
		if (!gesture || gesture.pointer !== event.pointerId) return;
		const current = gesture;
		gesture = null;
		if (current.kind === 'marquee') return;
		if (current.kind === 'thread') {
			if (current.moved) {
				const target = document.elementFromPoint(event.clientX, event.clientY);
				if (target && viewport.contains(target))
					connectTarget(target, worldPoint(localPoint(event)));
				else connectFrom = null;
				dragCompleted = true;
			} else if (current.pinId) connect(current.pinId);
		} else if (current.kind === 'pin' && !current.moved && current.pinId) {
			connect(current.pinId);
		} else if (current.moved) {
			dragCompleted = current.kind !== 'pan';
			if (current.kind === 'pan') persist();
			else remember(current.before);
		}
	}
	function cancelGesture(event?: PointerEvent) {
		if (gesture) {
			if (gesture.kind === 'marquee') selectedIds = [...gesture.cardIds];
			if (viewport?.hasPointerCapture(gesture.pointer))
				viewport.releasePointerCapture(gesture.pointer);
			board = gesture.before;
			gesture = null;
		}
		connectFrom = null;
		pinch = null;
		touches.clear();
		if (event && viewport?.hasPointerCapture(event.pointerId))
			viewport.releasePointerCapture(event.pointerId);
	}
	function cardKey(event: KeyboardEvent, card: BoardCard) {
		if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
			event.preventDefault();
			event.stopPropagation();
			if (!selectedIds.includes(card.id)) selectedIds = [card.id];
			nudgeSelection(event);
		} else if (event.key === 'Enter') {
			event.preventDefault();
			if (tool === 'thread' || connectFrom) {
				connectTarget(event.currentTarget as Element, {
					x: card.x + card.width / 2,
					y: card.y + card.height / 2
				});
			} else void editCard(card);
		}
	}
	function keyDown(event: KeyboardEvent) {
		if (!loaded) return;
		const target = event.target as HTMLElement;
		if (event.key === 'Escape') {
			cancelGesture();
			closeEditor();
			finishWriting();
			clearSelection();
			helpOpen = false;
			tool = 'select';
			return;
		}
		if (
			event.defaultPrevented ||
			target.closest('input, textarea, select, [contenteditable="true"], .card-writing') ||
			editorId
		)
			return;
		const modifier = event.ctrlKey || event.metaKey;
		if (modifier && event.key.toLowerCase() === 'a') {
			event.preventDefault();
			selectedIds = board.cards.map((card) => card.id);
			selectedThread = null;
			connectFrom = null;
			tool = 'select';
			helpOpen = false;
			viewport.focus();
			return;
		}
		if (modifier && event.key.toLowerCase() === 'z') {
			event.preventDefault();
			event.shiftKey ? redo() : undo();
			return;
		}
		if (modifier && event.key.toLowerCase() === 'y') {
			event.preventDefault();
			redo();
			return;
		}
		if (modifier && event.key.toLowerCase() === 'd') {
			event.preventDefault();
			duplicate();
			return;
		}
		if (modifier) return;
		if (target === viewport && event.key === 'Enter' && tool === 'note') {
			event.preventDefault();
			addCard('note');
			return;
		}
		if (
			target === viewport &&
			['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)
		) {
			event.preventDefault();
			if (selectedIds.length && tool === 'select') {
				nudgeSelection(event);
				return;
			}
			const step = event.shiftKey ? 150 : 50;
			board.camera.x += event.key === 'ArrowLeft' ? step : event.key === 'ArrowRight' ? -step : 0;
			board.camera.y += event.key === 'ArrowUp' ? step : event.key === 'ArrowDown' ? -step : 0;
			persist();
			return;
		}
		if (
			event.code === 'Space' &&
			(target === viewport || target.closest('[data-card], [data-pin]'))
		) {
			event.preventDefault();
			spaceHeld = true;
		} else if (event.key === 'Delete' || event.key === 'Backspace') {
			event.preventDefault();
			removeSelected();
		} else if (event.key.toLowerCase() === 'v') chooseTool('select');
		else if (event.key.toLowerCase() === 'h') chooseTool('hand');
		else if (event.key.toLowerCase() === 'n') chooseTool('note');
		else if (event.key.toLowerCase() === 'c') chooseTool('thread');
		else if (event.key === '+' || event.key === '=') zoomButton(1.2);
		else if (event.key === '-') zoomButton(1 / 1.2);
		else if (event.key === '1') fit();
		else if (event.key === '?') helpOpen = !helpOpen;
	}
	function pasteImage(event: ClipboardEvent) {
		if (!loaded || importing || editorId || event.defaultPrevented) return;
		const target = event.target;
		if (
			target instanceof HTMLElement &&
			(target.isContentEditable || target.closest('input, textarea, select'))
		)
			return;
		const file =
			Array.from(event.clipboardData?.files ?? []).find((file) => file.type.startsWith('image/')) ??
			Array.from(event.clipboardData?.items ?? [])
				.find((item) => item.kind === 'file' && item.type.startsWith('image/'))
				?.getAsFile();
		if (!file) return;
		event.preventDefault();
		void addImage(file, centerPoint(), 'Pasted image');
	}
	async function addImage(file?: File, point?: Point, title?: string) {
		if (!file || !loaded) return;
		if (board.cards.length >= MAX_CARDS) {
			error = 'This board is full. Remove a card before adding another image.';
			return;
		}
		if (
			!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) ||
			file.size > 15 * 1024 * 1024
		) {
			error = 'Choose a PNG, JPEG, or WebP image under 15 MB.';
			return;
		}
		try {
			const bitmap = await createImageBitmap(file);
			if (disposed || board.cards.length >= MAX_CARDS) {
				bitmap.close();
				if (!disposed) error = 'This board is full. Remove a card before adding another image.';
				return;
			}
			const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
			const canvas = document.createElement('canvas');
			canvas.width = Math.round(bitmap.width * scale);
			canvas.height = Math.round(bitmap.height * scale);
			const context = canvas.getContext('2d');
			if (!context) throw new Error('Image conversion unavailable');
			context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
			bitmap.close();
			const card = makeCard('image', point ?? centerPoint());
			card.image = canvas.toDataURL('image/webp', 0.85);
			card.title = title ?? file.name.replace(/\.[^.]+$/, '').slice(0, 200);
			card.height = Math.min(520, Math.max(200, (216 * canvas.height) / canvas.width + 84));
			if (card.image.length > 6_000_000) throw new Error('Image too large');
			try {
				// The board keeps only the stored file's URL, not the image bytes.
				card.image = await storeDataUrl(card.image);
			} catch (reason) {
				if (!disposed)
					error = reason instanceof Error ? reason.message : 'That image could not be uploaded.';
				imageInput.value = '';
				return;
			}
			if (disposed) return;
			if (board.cards.length >= MAX_CARDS) {
				error = 'This board is full. Remove a card before adding another image.';
				imageInput.value = '';
				return;
			}
			commit(() => {
				board.cards.push(card);
			});
			selectedIds = [card.id];
			selectedThread = null;
			connectFrom = null;
			finishWriting();
			tool = 'select';
			error = '';
			viewport.focus();
		} catch {
			error = 'That image could not be opened. Try a smaller PNG, JPEG, or WebP.';
		}
		imageInput.value = '';
	}
	function exportBoard() {
		const url = URL.createObjectURL(
			new Blob([serializeBoardBackup(snapshot())], { type: 'application/json' })
		);
		const link = document.createElement('a');
		link.href = url;
		link.download = `${board.name.replace(/[^a-z0-9-]/gi, '-').slice(0, 80) || 'corkboard'}.json`;
		document.body.appendChild(link);
		link.click();
		link.remove();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	}
	async function importBoard(file?: File) {
		if (!file) return;
		importing = true;
		try {
			const imported = await readBoardBackup(file);
			commit(() => {
				board = imported;
				revision = websiteRevision;
			});
			clearSelection();
			editorId = null;
			error = '';
		} catch {
			error =
				'This file is not a valid corkboard backup. Choose a JSON file exported from this board.';
		} finally {
			importing = false;
			importInput.value = '';
		}
	}

	async function publishBoard() {
		if (!loaded || !published || websiteSaving || gesture) return;
		finishWriting();
		const value = snapshot();
		const body = JSON.stringify({ revision, board: value });
		if (new TextEncoder().encode(body).byteLength > MAX_BOARD_BYTES) {
			websiteError = 'The board exceeds 20 MB. Export a backup and reduce image sizes.';
			return;
		}
		websiteSaving = true;
		websiteError = '';
		try {
			const response = await fetch(resolve('/api/corkboard/[id]', { id: boardId }), {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body,
				signal: AbortSignal.timeout(60_000)
			});
			const result = (await response.json()) as { message?: unknown; revision?: unknown } | null;
			if (!response.ok)
				throw new Error(
					typeof result?.message === 'string'
						? result.message
						: 'The website could not save this board.'
				);
			if (result?.revision !== revision + 1)
				throw new Error('Save could not be confirmed. Export your draft, then reload.');
			revision = result.revision as number;
			websiteRevision = revision;
			publishedContent = boardContent(value);
			preserveRecovery = false;
			persist();
		} catch (cause) {
			websiteError =
				cause instanceof Error ? cause.message : 'Save failed. Your local draft is preserved.';
		} finally {
			websiteSaving = false;
		}
	}
	function restoreDraft() {
		if (!recovery) return;
		const recovered = recovery;
		commit(() => {
			board = recovered.board;
			revision = recovered.revision;
		});
		recovery = null;
		clearSelection();
	}
	onMount(() => {
		void loadKatex()
			.then(() => {
				if (!disposed) mathReady = true;
			})
			.catch(() => {
				if (!disposed)
					error = 'Equation rendering could not load. Your writing is saved; reload to retry.';
			});
		void loadWebsiteDraft(draftId)
			.then(async (draft) => {
				const legacy = draft || draftId !== 'default' ? null : await loadBoard();
				const saved = draft ?? (legacy?.cards.length ? { revision: 0, board: legacy } : null);
				if (!disposed) {
					if (saved && (!published || saved.revision === published.revision)) {
						board = saved.board;
						revision = saved.revision;
					} else if (saved && boardContent(saved.board) !== publishedContent) {
						recovery = saved;
						preserveRecovery = true;
					}
					loaded = true;
					status = 'Saved in this browser';
				}
			})
			.catch(() => {
				loaded = true;
				status = 'Browser draft unavailable';
				error =
					'Your browser draft could not be loaded. You can still save to the website or export a backup.';
			});
		return () => {
			disposed = true;
			clearTimeout(wheelTimer);
			clearTimeout(writingTimer);
			if (loaded) {
				if (gesture) board = gesture.before;
				persist();
			}
		};
	});
	function attachViewport(node: HTMLDivElement) {
		viewport = node;
		node.addEventListener('wheel', onWheel, { passive: false });
		return () => node.removeEventListener('wheel', onWheel);
	}
</script>

<svelte:head>
	<link rel="stylesheet" href="/labbook/vendor/katex/katex.min.css" />
</svelte:head>

<svelte:window
	onkeydown={keyDown}
	onpaste={pasteImage}
	onkeyup={(event) => {
		if (event.code === 'Space') spaceHeld = false;
	}}
	onblur={() => {
		spaceHeld = false;
		cancelGesture();
	}}
/>

<section class="corkboard" aria-label="Reading corkboard">
	<header class="board-header">
		<div class="board-identity">
			<a
				class="board-icon-button"
				href={resolve('/corkboard')}
				aria-label="Back to corkboards"
				title="Back to corkboards"><Icon name="back" /></a
			>
			<div class="board-heading">
				<input
					class="board-name"
					aria-label="Board name"
					value={board.name}
					maxlength="100"
					disabled={!loaded}
					onchange={(event) =>
						commit(() => {
							board.name = event.currentTarget.value.trim() || 'Reading board';
						})}
				/>
				<p class="save-status" aria-live="polite">{status}</p>
			</div>
		</div>
		<div class="board-file-actions">
			<a class="board-button text-action" href={resolve(`/corkboard/${boardId}?view=public`)}
				>View published board</a
			>
			<button
				class="board-button publish-button text-action"
				disabled={!loaded || !published || websiteSaving || !!gesture || !websiteDirty}
				onclick={() => void publishBoard()}
				>{websiteSaving ? 'Saving to website…' : 'Save to website'}</button
			>
			<button
				class="board-button"
				aria-label="Import board"
				disabled={!loaded || importing}
				onclick={() => importInput.click()}
				title="Import a board backup. Your current board can be restored with Undo."
				><Icon name="upload" size={17} /><span>{importing ? 'Importing…' : 'Import'}</span></button
			>
			<button
				class="board-button"
				aria-label="Export board"
				disabled={!loaded}
				onclick={exportBoard}
				title="Export a portable JSON backup"
				><Icon name="download" size={17} /><span>Export</span></button
			>
			<button
				class={['board-icon-button', { active: helpOpen }]}
				aria-label="Board help and shortcuts"
				aria-expanded={helpOpen}
				onclick={() => {
					helpOpen = !helpOpen;
					editorId = null;
				}}><Icon name="help" /></button
			>
		</div>
	</header>
	<div class="board-publishing" aria-live="polite">
		{#if loadError || websiteError}
			<p role="alert">
				{loadError || websiteError}
				<a href={resolve('/corkboard/[id]', { id: boardId })} data-sveltekit-reload>Reload board</a>
			</p>
		{:else}
			<p>
				{websiteSaving
					? 'Saving your board and images…'
					: websiteDirty
						? 'Draft changes are not public. Save to website to share them with everyone.'
						: revision === 0
							? 'No board published yet. Add or import cards, then save to website.'
							: 'Saved to website · Everyone can view this board.'}
			</p>
		{/if}
		{#if recovery}
			<p>
				An older browser draft is available. <button class="board-button" onclick={restoreDraft}
					>Restore browser draft</button
				>
			</p>
		{/if}
	</div>
	<input
		class="hidden-input"
		{@attach (node) => {
			imageInput = node;
		}}
		type="file"
		accept="image/png,image/jpeg,image/webp"
		aria-label="Upload board image"
		onchange={(event) => void addImage(event.currentTarget.files?.[0])}
	/>
	<input
		class="hidden-input"
		{@attach (node) => {
			importInput = node;
		}}
		type="file"
		accept="application/json,.json"
		aria-label="Import board backup"
		onchange={(event) => void importBoard(event.currentTarget.files?.[0])}
	/>

	<!-- svelte-ignore a11y_no_noninteractive_tabindex (This canvas implements application keyboard controls; its cards and tools are individually accessible.) -->
	<div
		{@attach attachViewport}
		class={[
			'board-viewport',
			{
				panning: tool === 'hand' || spaceHeld || gesture?.kind === 'pan',
				connecting: tool === 'thread' || !!connectFrom,
				placing: tool === 'note'
			}
		]}
		tabindex="0"
		role="application"
		aria-label="Corkboard canvas"
		aria-describedby="board-instructions"
		onpointerdown={canvasDown}
		onpointermove={pointerMove}
		onpointerup={pointerUp}
		onpointercancel={cancelGesture}
		oncontextmenu={(event) => {
			const target = event.target as Element;
			if (
				!target.closest('[data-chrome]') ||
				target.closest('.resize-handle, .selection-count, .writing-move')
			)
				event.preventDefault();
		}}
		style:background-position={`${board.camera.x}px ${board.camera.y}px`}
		style:background-size={`${768 * board.camera.zoom}px`}
	>
		<div
			class="board-stage"
			style:transform={`translate(${board.camera.x}px, ${board.camera.y}px) scale(${board.camera.zoom})`}
		>
			{#each board.cards as card (card.id)}
				<div
					class={[
						'board-card',
						{
							chosen: selectedIds.includes(card.id),
							writing: writingId === card.id,
							'thread-source': sourcePin?.cardId === card.id,
							frameless: card.kind === 'image' && card.showFrame === false
						}
					]}
					data-color={card.color}
					data-kind={card.kind}
					style:left={`${card.x}px`}
					style:top={`${card.y}px`}
					style:width={`${card.width}px`}
					style:height={`${card.height}px`}
				>
					{#if writingId === card.id}
						<WritingCard
							{card}
							{mathReady}
							onupdate={(change) => updateWriting(card.id, change)}
							ondone={() => {
								finishWriting();
								viewport.focus();
							}}
							onmove={(event) =>
								startGesture(event, event.button === 1 || spaceHeld ? 'pan' : 'move', card)}
							onmovekey={(event) => {
								if (event.key.startsWith('Arrow')) {
									event.preventDefault();
									nudgeSelection(event);
								}
							}}
						/>
					{:else}
						<div
							class="card-face"
							role="button"
							tabindex="0"
							data-card={card.id}
							aria-label={`${cardName(card)}. ${card.kind}. Enter to edit, arrow keys to move.`}
							aria-pressed={selectedIds.includes(card.id)}
							onpointerdown={(event) => cardDown(event, card)}
							onclick={(event) => cardClick(event, card)}
							ondblclick={() => {
								if (tool !== 'thread' && tool !== 'hand') void editCard(card);
							}}
							onkeydown={(event) => cardKey(event, card)}
						>
							{#if card.kind === 'image'}
								<img
									class="pinned-image"
									src={card.image}
									alt={card.text || card.title || 'Pinned image'}
									draggable="false"
								/>
							{/if}
							{#if (card.kind !== 'image' || card.showFrame !== false) && (card.title || card.kind === 'image')}<strong
									class="card-title">{card.title || 'Image'}</strong
								>{/if}
							{#if card.kind !== 'image' && card.text}
								<div class="card-text" inert>
									<MarkdownContent source={card.text} attachments={card.attachments} {mathReady} />
								</div>
							{/if}
						</div>
					{/if}
					{#if selectedCard?.id === card.id && tool !== 'thread'}
						<button
							class="resize-handle"
							aria-label={`Resize ${cardName(card)}`}
							data-chrome
							onpointerdown={(event) => startGesture(event, 'resize', card)}
							onkeydown={(event) => {
								if (event.key.startsWith('Arrow')) {
									event.preventDefault();
									event.stopPropagation();
									commit(() => {
										card.width = Math.max(
											180,
											Math.min(
												1000,
												card.width +
													(event.key === 'ArrowRight' ? 10 : event.key === 'ArrowLeft' ? -10 : 0)
											)
										);
										card.height = Math.max(
											160,
											Math.min(
												1200,
												card.height +
													(event.key === 'ArrowDown' ? 10 : event.key === 'ArrowUp' ? -10 : 0)
											)
										);
									});
								}
							}}><Icon name="resize" size={15} /></button
						>
					{/if}
				</div>
			{/each}
			{#if selectionBounds && tool === 'select' && !marquee}
				<div
					class="group-selection"
					style:--selection-ui-scale={1 / board.camera.zoom}
					style:left={`${selectionBounds.x - 8}px`}
					style:top={`${selectionBounds.y - 8}px`}
					style:width={`${selectionBounds.width + 16}px`}
					style:height={`${selectionBounds.height + 16}px`}
				>
					<button
						class="selection-count"
						data-chrome
						aria-label="Move selected items"
						title="Drag to move selected items; arrow keys move in steps"
						onpointerdown={(event) => startGesture(event, 'move')}
						onkeydown={(event) => {
							if (!event.key.startsWith('Arrow')) return;
							event.preventDefault();
							event.stopPropagation();
							nudgeSelection(event);
						}}>{selectedCards.length} items selected</button
					>
					<button
						class="resize-handle group-resize"
						data-chrome
						aria-label="Resize selected items"
						title="Drag to resize together; arrow keys resize in steps"
						onpointerdown={(event) => startGesture(event, 'resize')}
						onkeydown={(event) => {
							if (!event.key.startsWith('Arrow')) return;
							event.preventDefault();
							event.stopPropagation();
							const factor = ['ArrowLeft', 'ArrowUp'].includes(event.key) ? 0.95 : 1.05;
							commit(() => applyCards(resizeCards(selectedCards, factor)));
						}}><Icon name="resize" size={18} /></button
					>
				</div>
			{/if}
			<svg class="thread-layer" aria-label="Red thread connections">
				{#each board.threads as thread (thread.id)}
					{@const from = pinMap.get(thread.from)}
					{@const to = pinMap.get(thread.to)}
					{#if from && to}
						{@const path = threadPath(from.point, to.point)}
						<path class="thread-shadow" d={path} />
						<path
							class={['red-thread', { 'selected-thread': selectedThread === thread.id }]}
							d={path}
						/>
						<path
							class="thread-hit"
							data-thread={thread.id}
							d={path}
							role="button"
							tabindex="0"
							aria-label={`Thread: ${pinName(from)} to ${pinName(to)}`}
							onpointerdown={(event) => {
								dragCompleted = false;
								if (tool === 'hand' || spaceHeld || event.button === 1 || event.button === 2)
									startGesture(event, 'pan');
								else event.stopPropagation();
							}}
							onclick={(event) => {
								event.stopPropagation();
								if (dragCompleted) {
									dragCompleted = false;
									return;
								}
								if (tool === 'hand' || spaceHeld) return;
								if (tool === 'thread' || connectFrom) {
									connectTarget(event.currentTarget, worldPoint(localPoint(event)));
									return;
								}
								selectedThread = thread.id;
								selectedPin = null;
								selectedIds = [];
							}}
							onkeydown={(event) => {
								if (event.key === 'Enter' || event.key === ' ') {
									event.preventDefault();
									if (tool === 'thread' || connectFrom) {
										const path = event.currentTarget;
										const point = path.getPointAtLength(path.getTotalLength() / 2);
										connectTarget(path, point);
										return;
									}
									selectedThread = thread.id;
									selectedPin = null;
									selectedIds = [];
								}
							}}
						/>
					{/if}
				{/each}
				{#if sourcePin}<path
						class="red-thread preview-thread"
						d={threadPath(sourcePin.point, pointer)}
					/>{/if}
			</svg>
			{#each pins as pin (pin.id)}
				{@const card = pin.cardId ? cardMap.get(pin.cardId) : undefined}
				{#if card?.kind !== 'image' || card.showPin !== false || tool === 'thread' || connectFrom}
					<button
						class={['card-pin', { 'pin-active': connectFrom === pin.id || selectedPin === pin.id }]}
						data-pin={pin.id}
						data-pin-card={pin.cardId}
						style:left={`${pin.point.x - 22}px`}
						style:top={`${pin.point.y - 29}px`}
						aria-label={`Connect pin: ${pinName(pin)}`}
						title="Drag to reposition this pin. Click two pins to connect, or drag in the Thread tool."
						onpointerdown={(event) => pinDown(event, pin)}
						onkeydown={(event) => {
							if (!event.key.startsWith('Arrow')) return;
							event.preventDefault();
							event.stopPropagation();
							const point = pin.point;
							const amount = event.shiftKey ? 20 : 5;
							commit(() => {
								movePin(board, pin.id, {
									x:
										point.x +
										(event.key === 'ArrowLeft' ? -amount : event.key === 'ArrowRight' ? amount : 0),
									y:
										point.y +
										(event.key === 'ArrowUp' ? -amount : event.key === 'ArrowDown' ? amount : 0)
								});
							});
						}}
						onclick={(event) => {
							if (event.detail === 0) {
								pointer = pin.point;
								connect(pin.id);
							}
						}}><img src="/corkboard/pin.png" alt="" draggable="false" /></button
					>
				{/if}
			{/each}
			{#if marquee}
				<div
					class="selection-marquee"
					aria-hidden="true"
					style:--selection-ui-scale={1 / board.camera.zoom}
					style:left={`${marquee.x}px`}
					style:top={`${marquee.y}px`}
					style:width={`${marquee.width}px`}
					style:height={`${marquee.height}px`}
				></div>
			{/if}
		</div>

		<div
			class="selection-toolbar board-panel"
			data-chrome
			role="toolbar"
			aria-label="Board actions"
		>
			<button
				class="board-icon-button"
				aria-label="Undo"
				title="Undo (Ctrl+Z)"
				disabled={!past.length || !!editorId}
				onclick={undo}><Icon name="undo" size={18} /></button
			>
			<button
				class="board-icon-button"
				aria-label="Redo"
				title="Redo (Ctrl+Shift+Z)"
				disabled={!future.length || !!editorId}
				onclick={redo}><Icon name="redo" size={18} /></button
			>
			<span class="toolbar-divider"></span>
			<button
				class="board-icon-button"
				aria-label="Edit selected card"
				title="Edit selected card"
				disabled={!selectedCard}
				onclick={() => {
					if (selectedCard) void editCard(selectedCard);
				}}><Icon name="edit" size={18} /></button
			>
			<button
				class="board-icon-button"
				aria-label="Duplicate selected card"
				title="Duplicate (Ctrl+D)"
				disabled={!selectedCard}
				onclick={duplicate}><Icon name="copy" size={18} /></button
			>
			<button
				class="board-icon-button"
				aria-label="Add pin to selected card"
				title="Add another thread pin to this card"
				disabled={!selectedCard}
				onclick={addSelectedPin}><Icon name="pin" size={18} /></button
			>
			<button
				class="board-icon-button delete-button"
				aria-label="Delete selection"
				title="Delete selection (Delete)"
				disabled={!selectedIds.length && !selectedThread && !removablePin}
				onclick={removeSelected}><Icon name="trash" size={18} /></button
			>
			{#if selectedCard?.url}<a
					class="board-icon-button"
					href={selectedCard.url}
					target="_blank"
					rel="external noopener noreferrer"
					aria-label="Open paper link"
					title="Open paper link"><Icon name="external" size={18} /></a
				>{/if}
		</div>

		{#if loaded && board.cards.length === 0 && !editorId}
			<div class="board-empty" data-chrome>
				<Icon name="pin" size={30} />
				<h1>A place to connect ideas.</h1>
				<p>Pin a paper, catch a thought,<br />and follow the red thread.</p>
				<div class="empty-actions">
					<button class="board-button primary-button" onclick={() => addCard('note')}
						><Icon name="plus" size={18} />Add a note</button
					><button class="board-button" onclick={() => addCard('paper')}
						><Icon name="paper" size={18} />Add writing</button
					>
				</div>
			</div>
		{/if}

		{#if error}
			<div class="board-error board-panel" data-chrome role="alert">
				<p>{error}</p>
				<button class="board-icon-button" aria-label="Dismiss error" onclick={() => (error = '')}
					><Icon name="close" size={18} /></button
				>
			</div>
		{/if}

		{#if editingCard}
			<aside class="board-inspector board-panel" data-chrome aria-label="Card editor">
				<form onsubmit={saveEdit}>
					<div class="inspector-heading">
						<h2>Image details</h2>
						<button
							type="button"
							class="board-icon-button"
							aria-label="Close editor"
							onclick={closeEditor}><Icon name="close" size={18} /></button
						>
					</div>
					<label for="card-title">Title</label><input
						{@attach (node) => {
							node.focus();
						}}
						id="card-title"
						bind:value={draft.title}
						maxlength="200"
						placeholder="Image title"
					/>
					<label for="card-text">Description</label><textarea
						id="card-text"
						bind:value={draft.text}
						rows="6"
						maxlength="20000"
						placeholder="What stands out? What does it connect to?"></textarea>
					{#if editingCard.kind === 'image'}
						<label class="image-pin-option">
							<input type="checkbox" bind:checked={draft.showFrame} />
							Show border and title
						</label>
						<label class="image-pin-option">
							<input type="checkbox" bind:checked={draft.showPin} />
							<span>Show red pin</span>
						</label>
						<p class="image-pin-hint">
							Connections stay attached. Hidden pins appear while connecting.
						</p>
					{/if}
					<fieldset class="note-colors">
						<legend>Paper color</legend>{#each COLORS as color (color)}<label
								class="color-option"
								data-color={color}
								><input
									type="radio"
									name="paper-color"
									value={color}
									bind:group={draft.color}
									aria-label={`${color} paper`}
								/><span
									>{#if draft.color === color}<Icon name="check" size={17} />{/if}</span
								></label
							>{/each}
					</fieldset>
					<div class="editor-actions">
						<button type="button" class="board-button" onclick={closeEditor}>Cancel</button><button
							class="board-button primary-button"
							type="submit">Save details</button
						>
					</div>
				</form>
			</aside>
		{:else if helpOpen}
			<aside class="board-inspector help-panel board-panel" data-chrome aria-label="Board help">
				<div class="inspector-heading">
					<h2>Make yourself at home.</h2>
					<button
						class="board-icon-button"
						aria-label="Close help"
						onclick={() => (helpOpen = false)}><Icon name="close" size={18} /></button
					>
				</div>
				<p>
					Add notes, writing, or images. Drag cards to arrange them. Double-click a note or writing
					card to write directly on it. Writing saves automatically; choose Done or press Esc to
					finish.
				</p>
				<p>
					<strong>Write with math.</strong> Use Markdown, $…$ for inline LaTeX, or $$…$$ for display equations.
					The Equation menu inserts templates. Split shows a live preview; Read shows formatted writing.
					Drag the small move handle to reposition a card while writing, or its bottom corner to resize
					it.
				</p>
				<p>
					<strong>Arrange together.</strong> In Select, drag a box across empty cork to select items.
					Hold Shift to add to the selection, or use Ctrl+A (⌘A on Mac) to select all. Drag any selected
					item or the selection label to move the group; drag its outer corner to resize it.
				</p>
				<p>
					<strong>Follow the thread.</strong> In Thread, click anywhere on a card to add a pin, then click
					another card or an existing pin to connect. Each card can have multiple pins and connections.
					Click an existing thread to join it at a new junction. Click empty cork to place a freestanding
					pin. In Select, drag pins to reposition them; attached pins follow cards as they move and resize.
				</p>
				<p>
					<strong>Move around.</strong> Drag with the right or middle mouse button to pan. You can also
					use Hand or hold Space while dragging.
				</p>
				<dl>
					<div>
						<dt>Select all items</dt>
						<dd><kbd>Ctrl A</kbd> / <kbd>⌘ A</kbd></dd>
					</div>
					<div>
						<dt>Select / move</dt>
						<dd><kbd>V</kbd></dd>
					</div>
					<div>
						<dt>Pan the board</dt>
						<dd><kbd>H</kbd>, then arrow keys</dd>
					</div>
					<div>
						<dt>Place a note</dt>
						<dd><kbd>N</kbd>, then <kbd>Enter</kbd></dd>
					</div>
					<div>
						<dt>Connect pins</dt>
						<dd><kbd>C</kbd></dd>
					</div>
					<div>
						<dt>Paste an image</dt>
						<dd><kbd>Ctrl V</kbd> / <kbd>⌘ V</kbd></dd>
					</div>
					<div>
						<dt>Fit everything</dt>
						<dd><kbd>1</kbd></dd>
					</div>
					<div>
						<dt>Zoom</dt>
						<dd>Scroll / <kbd>+</kbd> <kbd>−</kbd></dd>
					</div>
					<div>
						<dt>Move selection / pin</dt>
						<dd>Arrow keys</dd>
					</div>
					<div>
						<dt>Undo / redo</dt>
						<dd><kbd>Ctrl Z</kbd> / <kbd>Ctrl Shift Z</kbd></dd>
					</div>
				</dl>
				<p class="local-note">
					Saved automatically in this browser on this device. Export a backup to move your board
					elsewhere. Import replaces this board; Undo brings it back.
				</p>
			</aside>
		{/if}

		<div class="board-bottom" data-chrome>
			<div class="zoom-toolbar board-panel" role="toolbar" aria-label="Canvas zoom">
				<button
					class="board-icon-button"
					aria-label="Zoom out"
					disabled={!loaded || board.camera.zoom <= MIN_ZOOM}
					onclick={() => zoomButton(1 / 1.2)}><Icon name="minus" size={18} /></button
				>
				<button
					class="zoom-value"
					title="Reset zoom to 100%"
					disabled={!loaded}
					onclick={() => {
						zoom(1 / board.camera.zoom);
						persist();
					}}>{Math.round(board.camera.zoom * 100)}%</button
				>
				<button
					class="board-icon-button"
					aria-label="Zoom in"
					disabled={!loaded || board.camera.zoom >= MAX_ZOOM}
					onclick={() => zoomButton(1.2)}><Icon name="plus" size={18} /></button
				>
				<span class="toolbar-divider"></span><button
					class="board-icon-button"
					aria-label="Fit board to screen"
					title="Fit board (1)"
					disabled={!loaded}
					onclick={fit}><Icon name="fit" size={18} /></button
				>
			</div>
			<div class="creation-toolbar board-panel" role="toolbar" aria-label="Canvas tools">
				<button
					class={['tool-button', { active: tool === 'select' }]}
					aria-label="Select tool"
					aria-pressed={tool === 'select'}
					title="Select (V)"
					disabled={!loaded}
					onclick={() => chooseTool('select')}><Icon name="select" /><span>Select</span></button
				>
				<button
					class={['tool-button', { active: tool === 'hand' }]}
					aria-label="Hand tool"
					aria-pressed={tool === 'hand'}
					title="Pan (H or hold Space)"
					disabled={!loaded}
					onclick={() => chooseTool('hand')}><Icon name="hand" /><span>Hand</span></button
				>
				<span class="toolbar-divider"></span>
				<button
					class={['tool-button', { active: tool === 'note' }]}
					aria-label="Note tool"
					aria-pressed={tool === 'note'}
					title="Place a note (N)"
					disabled={!loaded}
					onclick={() => chooseTool('note')}><Icon name="note" /><span>Note</span></button
				>
				<button
					class="tool-button"
					aria-label="Add writing card"
					title="Write with Markdown and LaTeX"
					disabled={!loaded}
					onclick={() => addCard('paper')}><Icon name="paper" /><span>Write</span></button
				>
				<button
					class={['tool-button thread-tool', { active: tool === 'thread' }]}
					aria-label="Red thread tool"
					aria-pressed={tool === 'thread'}
					title="Connect with red thread (C)"
					disabled={!loaded}
					onclick={() => chooseTool('thread')}><Icon name="thread" /><span>Thread</span></button
				>
				<button
					class="tool-button"
					aria-label="Add image"
					title="Pin an image or paste with Ctrl+V / ⌘V"
					disabled={!loaded}
					onclick={() => imageInput.click()}><Icon name="image" /><span>Image</span></button
				>
			</div>
			<p class="board-count">
				{board.cards.length}
				{board.cards.length === 1 ? 'card' : 'cards'}<span>
					· {board.threads.length} {board.threads.length === 1 ? 'thread' : 'threads'}</span
				>
			</p>
		</div>
		<p
			id="board-instructions"
			class={['board-hint', { 'hint-active': tool !== 'select' || !!connectFrom }]}
			data-chrome
		>
			{hint}
		</p>
	</div>
</section>
