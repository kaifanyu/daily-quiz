type Direction = 'forward' | 'backward' | 'none';
type Selection = { selectionStart: number; selectionEnd: number };
type Snapshot = Selection & {
	value: string;
	direction: Direction;
	scrollTop: number;
	scrollLeft: number;
};
type Edit = { at: number; removed: number; inserted: string };

const MAX_SNAPSHOTS = 80;
// UTF-16 code units, approximately 16 MB. The current document is always retained.
const MAX_HISTORY_CHARACTERS = 8_000_000;
const TYPING_PAUSE_MS = 1000;

function selection(value: string, start = value.length, end = start): Selection {
	const boundedStart = Math.max(
		0,
		Math.min(value.length, Number.isFinite(start) ? Math.trunc(start) : 0)
	);
	const boundedEnd = Math.max(
		boundedStart,
		Math.min(value.length, Number.isFinite(end) ? Math.trunc(end) : boundedStart)
	);
	return { selectionStart: boundedStart, selectionEnd: boundedEnd };
}

/** Indent the selected lines, keeping the original selected text selected. */
export function indentTextarea(
	value: string,
	start: number,
	end: number,
	outdent = false
): Selection & { value: string } {
	const range = selection(value, start, end);
	const lineStart = (at: number) => (at === 0 ? 0 : value.lastIndexOf('\n', at - 1) + 1);
	const first = lineStart(range.selectionStart);
	if (!outdent && range.selectionStart === range.selectionEnd) {
		const listLine = /^[ \t]*(?:[-+*]|\d+[.)])[ \t]+/.test(value.slice(first));
		const at = listLine ? first : range.selectionStart;
		return {
			value: `${value.slice(0, at)}  ${value.slice(at)}`,
			selectionStart: range.selectionStart + 2,
			selectionEnd: range.selectionEnd + 2
		};
	}
	// A selection ending at the next line's beginning does not include that line.
	const last = lineStart(
		range.selectionEnd > range.selectionStart ? range.selectionEnd - 1 : range.selectionEnd
	);
	const edits: Edit[] = [];
	for (let at = first; at <= last; ) {
		const removed = outdent ? (/^(?:\t| {1,2})/.exec(value.slice(at))?.[0].length ?? 0) : 0;
		if (!outdent || removed) edits.push({ at, removed, inserted: outdent ? '' : '  ' });
		const newline = value.indexOf('\n', at);
		if (newline === -1) break;
		at = newline + 1;
	}
	const map = (offset: number) =>
		offset +
		edits.reduce((change, edit) => {
			if (offset < edit.at) return change;
			return change + edit.inserted.length - Math.min(edit.removed, offset - edit.at);
		}, 0);
	let next = value;
	for (const edit of [...edits].reverse()) {
		next = next.slice(0, edit.at) + edit.inserted + next.slice(edit.at + edit.removed);
	}
	return {
		value: next,
		selectionStart: map(range.selectionStart),
		selectionEnd: map(range.selectionEnd)
	};
}

/**
 * Keep one instance per document/section. Remounting the same value retains undo;
 * unexpected external values start a new history. Model-side edits use record
 * before updating the DOM; loading a replacement document uses reset.
 */
export function createTextareaHistory(initialValue = '') {
	const snapshot = (value: string, start?: number, end?: number): Snapshot => ({
		value,
		...selection(value, start, end),
		direction: 'none',
		scrollTop: 0,
		scrollLeft: 0
	});
	let states = [snapshot(initialValue)];
	let position = 0;
	let characters = initialValue.length;
	let node: HTMLTextAreaElement | null = null;
	let detach: (() => void) | null = null;
	let mountedBefore = false;
	let restoring = false;
	let composing = false;
	let escapeTab = false;
	let before: Snapshot | null = null;
	let group: { kind: string; time: number; start: number; end: number } | null = null;
	const current = () => states[position];
	const fromNode = (element: HTMLTextAreaElement): Snapshot => ({
		value: element.value,
		...selection(element.value, element.selectionStart, element.selectionEnd),
		direction: element.selectionDirection,
		scrollTop: element.scrollTop,
		scrollLeft: element.scrollLeft
	});
	const editable = (element: HTMLTextAreaElement) => !element.readOnly && !element.disabled;
	const stopGroup = () => {
		group = null;
		before = null;
	};

	function reset(value: string, start?: number, end?: number) {
		states = [snapshot(value, start, end)];
		position = 0;
		characters = value.length;
		stopGroup();
	}

	function capture(element: HTMLTextAreaElement) {
		if (element.value !== current().value)
			reset(element.value, element.selectionStart, element.selectionEnd);
		states[position] = fromNode(element);
	}

	function commit(next: Snapshot, kind?: string) {
		if (next.value === current().value) {
			states[position] = next;
			before = null;
			return;
		}
		const time = Date.now();
		const merge = Boolean(
			kind &&
			group &&
			group.kind === kind &&
			time - group.time < TYPING_PAUSE_MS &&
			before &&
			before.value === current().value &&
			before.selectionStart === group.start &&
			before.selectionEnd === group.end &&
			position === states.length - 1 &&
			position > 0
		);
		if (merge) {
			characters += next.value.length - current().value.length;
			states[position] = next;
		} else {
			for (const state of states.splice(position + 1)) characters -= state.value.length;
			states.push(next);
			position++;
			characters += next.value.length;
		}
		while (
			states.length > 1 &&
			(states.length > MAX_SNAPSHOTS || characters > MAX_HISTORY_CHARACTERS)
		) {
			characters -= states.shift()!.value.length;
			position--;
		}
		group = kind ? { kind, time, start: next.selectionStart, end: next.selectionEnd } : null;
		before = null;
	}

	function dispatchInput(element: HTMLTextAreaElement, inputType: string) {
		const view = element.ownerDocument.defaultView;
		const Input = view?.InputEvent;
		const PlainEvent = view?.Event ?? Event;
		let event: Event;
		try {
			event = Input
				? new Input('input', { bubbles: true, inputType })
				: new PlainEvent('input', { bubbles: true });
		} catch {
			event = new PlainEvent('input', { bubbles: true });
		}
		restoring = true;
		try {
			element.dispatchEvent(event);
		} finally {
			restoring = false;
		}
	}

	function apply(element: HTMLTextAreaElement, state: Snapshot, inputType: string) {
		const top = element.scrollTop,
			left = element.scrollLeft;
		element.value = state.value;
		element.setSelectionRange(state.selectionStart, state.selectionEnd, state.direction);
		element.scrollTop = top;
		element.scrollLeft = left;
		dispatchInput(element, inputType);
		// Autosave listeners may also resize the textarea synchronously.
		element.scrollTop = top;
		element.scrollLeft = left;
	}

	function travel(element: HTMLTextAreaElement, forward: boolean) {
		capture(element);
		stopGroup();
		const next = position + (forward ? 1 : -1);
		if (next < 0 || next >= states.length) return;
		position = next;
		apply(element, current(), forward ? 'historyRedo' : 'historyUndo');
	}

	function record(value: string, start?: number, end?: number) {
		if (node && node.value === current().value) capture(node);
		stopGroup();
		commit(snapshot(value, start, end));
	}

	function attach(element: HTMLTextAreaElement) {
		detach?.();
		node = element;
		if (element.value !== current().value)
			reset(element.value, element.selectionStart, element.selectionEnd);
		else if (mountedBefore) {
			element.setSelectionRange(
				current().selectionStart,
				current().selectionEnd,
				current().direction
			);
			element.scrollTop = current().scrollTop;
			element.scrollLeft = current().scrollLeft;
		}
		capture(element);
		mountedBefore = true;
		composing = false;
		escapeTab = false;

		const onBeforeInput = (event: Event) => {
			const input = event as InputEvent;
			if (restoring || composing || input.isComposing || !editable(element)) return;
			if (input.inputType === 'historyUndo' || input.inputType === 'historyRedo') {
				if (input.cancelable) {
					input.preventDefault();
					travel(element, input.inputType === 'historyRedo');
				}
				return;
			}
			capture(element);
			before = fromNode(element);
		};
		const onInput = (event: Event) => {
			const input = event as InputEvent;
			if (restoring || composing || input.isComposing || !editable(element)) return;
			const ordinary =
				before &&
				before.selectionStart === before.selectionEnd &&
				((input.inputType === 'insertText' && Boolean(input.data) && !/[\r\n]/.test(input.data!)) ||
					input.inputType === 'deleteContentBackward' ||
					input.inputType === 'deleteContentForward');
			commit(fromNode(element), ordinary ? input.inputType : undefined);
		};
		const onCompositionStart = () => {
			if (!editable(element)) return;
			capture(element);
			stopGroup();
			composing = true;
		};
		const onCompositionEnd = () => {
			if (!composing) return;
			composing = false;
			commit(fromNode(element));
			stopGroup();
		};
		const onPointerDown = () => {
			stopGroup();
			escapeTab = false;
		};
		const onSelect = () => {
			if (restoring || composing || element.value !== current().value) return;
			if (group && (element.selectionStart !== group.start || element.selectionEnd !== group.end))
				stopGroup();
			states[position] = fromNode(element);
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (
				event.defaultPrevented ||
				!editable(element) ||
				composing ||
				event.isComposing ||
				event.keyCode === 229
			)
				return;
			capture(element);
			if (event.key === 'Escape') {
				stopGroup();
				escapeTab = true;
				return;
			}
			const releaseTab = escapeTab;
			if (!['Control', 'Meta', 'Alt', 'Shift'].includes(event.key)) escapeTab = false;
			const key = event.key.toLowerCase();
			const command = (event.ctrlKey || event.metaKey) && !event.altKey;
			if (
				command &&
				(key === 'z' || (key === 'y' && event.ctrlKey && !event.metaKey && !event.shiftKey))
			) {
				event.preventDefault();
				travel(element, key === 'y' || event.shiftKey);
				return;
			}
			if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey) {
				stopGroup();
				if (releaseTab) return;
				event.preventDefault();
				capture(element);
				const result = indentTextarea(
					element.value,
					element.selectionStart,
					element.selectionEnd,
					event.shiftKey
				);
				if (result.value !== element.value) {
					commit({ ...fromNode(element), ...result });
					apply(element, current(), event.shiftKey ? 'deleteContentBackward' : 'insertText');
				}
				return;
			}
			if (command || event.altKey || /^(?:Arrow|Home|End|Page|Enter)/.test(event.key)) stopGroup();
		};
		element.addEventListener('beforeinput', onBeforeInput, true);
		element.addEventListener('input', onInput, true);
		element.addEventListener('keydown', onKeyDown, true);
		element.addEventListener('compositionstart', onCompositionStart, true);
		element.addEventListener('compositionend', onCompositionEnd, true);
		element.addEventListener('pointerdown', onPointerDown, true);
		element.addEventListener('select', onSelect, true);
		let active = true;
		const cleanup = () => {
			if (!active) return;
			active = false;
			if (composing) onCompositionEnd();
			if (element.value === current().value) states[position] = fromNode(element);
			element.removeEventListener('beforeinput', onBeforeInput, true);
			element.removeEventListener('input', onInput, true);
			element.removeEventListener('keydown', onKeyDown, true);
			element.removeEventListener('compositionstart', onCompositionStart, true);
			element.removeEventListener('compositionend', onCompositionEnd, true);
			element.removeEventListener('pointerdown', onPointerDown, true);
			element.removeEventListener('select', onSelect, true);
			if (node === element) {
				node = null;
				detach = null;
			}
			stopGroup();
		};
		detach = cleanup;
		return cleanup;
	}

	return { attach, record, reset };
}
