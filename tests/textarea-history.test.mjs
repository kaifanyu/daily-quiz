import assert from 'node:assert/strict';
import test from 'node:test';
import { createTextareaHistory, indentTextarea } from '../src/lib/labbook/textarea-history.ts';

class FakeInputEvent extends Event {
	constructor(type, options = {}) {
		super(type, options);
		this.inputType = options.inputType ?? '';
		this.data = options.data ?? null;
		this.isComposing = options.isComposing ?? false;
	}
}

class Textarea extends EventTarget {
	constructor(value = '') {
		super();
		this.value = value;
		this.selectionStart = this.selectionEnd = value.length;
		this.selectionDirection = 'none';
		this.scrollTop = this.scrollLeft = 0;
		this.readOnly = this.disabled = false;
		this.ownerDocument = { defaultView: { Event, InputEvent: FakeInputEvent } };
	}
	removeEventListener(type, listener, options) {
		// Node's EventTarget requires the object form to remove capture listeners;
		// browser EventTarget accepts either the boolean or object form.
		super.removeEventListener(
			type,
			listener,
			typeof options === 'boolean' ? { capture: options } : options
		);
	}
	setSelectionRange(start, end, direction = 'none') {
		this.selectionStart = start;
		this.selectionEnd = end;
		this.selectionDirection = direction;
		this.dispatchEvent(new Event('select'));
	}
	setRangeText(text, start = this.selectionStart, end = this.selectionEnd) {
		this.value = this.value.slice(0, start) + text + this.value.slice(end);
		this.setSelectionRange(start + text.length, start + text.length);
	}
}

function key(node, key, modifiers = {}) {
	const event = new Event('keydown', { cancelable: true, bubbles: true });
	Object.assign(
		event,
		{
			key,
			ctrlKey: false,
			metaKey: false,
			shiftKey: false,
			altKey: false,
			isComposing: false,
			keyCode: 0
		},
		modifiers
	);
	node.dispatchEvent(event);
	return event;
}
function edit(node, text, inputType = 'insertText', extras = {}) {
	const options = { bubbles: true, inputType, data: text, ...extras };
	const before = new FakeInputEvent('beforeinput', { ...options, cancelable: true });
	if (!node.dispatchEvent(before)) return;
	node.setRangeText(text);
	node.dispatchEvent(new FakeInputEvent('input', options));
}
function setup(value = '') {
	const node = new Textarea(value);
	const history = createTextareaHistory(value);
	const cleanup = history.attach(node);
	return { node, history, cleanup };
}
const undo = (node) => key(node, 'z', { ctrlKey: true });
const redo = (node) => key(node, 'z', { metaKey: true, shiftKey: true });

test('ordinary typing coalesces and undo/redo dispatch input for autosave', () => {
	const { node } = setup('');
	const events = [];
	node.addEventListener('input', (event) =>
		events.push({ value: node.value, type: event.inputType, bubbles: event.bubbles })
	);
	for (const letter of 'hello') edit(node, letter);
	assert.equal(undo(node).defaultPrevented, true);
	assert.equal(node.value, '');
	assert.equal(node.selectionStart, 0);
	redo(node);
	assert.equal(node.value, 'hello');
	assert.equal(node.selectionStart, 5);
	assert.deepEqual(events.slice(-2), [
		{ value: '', type: 'historyUndo', bubbles: true },
		{ value: 'hello', type: 'historyRedo', bubbles: true }
	]);
});

test('a pause ends the typing group', (t) => {
	const originalNow = Date.now;
	let now = 100;
	Date.now = () => now;
	t.after(() => {
		Date.now = originalNow;
	});
	const { node } = setup('');
	edit(node, 'a');
	now += 1001;
	edit(node, 'b');
	undo(node);
	assert.equal(node.value, 'a');
	undo(node);
	assert.equal(node.value, '');
});

test('consecutive backspaces coalesce without consuming the preceding insertion step', () => {
	const { node } = setup('base');
	edit(node, 'XYZ', 'insertFromPaste');
	for (let i = 0; i < 2; i++) {
		const at = node.selectionStart;
		node.dispatchEvent(
			new FakeInputEvent('beforeinput', { inputType: 'deleteContentBackward', cancelable: true })
		);
		node.value = node.value.slice(0, at - 1) + node.value.slice(at);
		node.setSelectionRange(at - 1, at - 1);
		node.dispatchEvent(new FakeInputEvent('input', { inputType: 'deleteContentBackward' }));
	}
	assert.equal(node.value, 'baseX');
	undo(node);
	assert.equal(node.value, 'baseXYZ');
	undo(node);
	assert.equal(node.value, 'base');
});

test('moving the caret starts a separate undo step and restores the previous caret', () => {
	const { node } = setup('');
	edit(node, 'a');
	edit(node, 'b');
	node.setSelectionRange(0, 0);
	edit(node, 'X');
	undo(node);
	assert.equal(node.value, 'ab');
	assert.equal(node.selectionStart, 0);
	undo(node);
	assert.equal(node.value, '');
});

test('paste, range replacements, and programmatic input remain isolated steps', () => {
	const { node } = setup('alpha beta');
	node.setSelectionRange(6, 10, 'backward');
	edit(node, 'gamma', 'insertFromPaste');
	node.setSelectionRange(0, 5);
	node.dispatchEvent(
		new FakeInputEvent('beforeinput', {
			inputType: 'insertReplacementText',
			data: '**alpha**',
			cancelable: true
		})
	);
	node.setRangeText('**alpha**');
	node.dispatchEvent(new Event('input', { bubbles: true }));
	undo(node);
	assert.equal(node.value, 'alpha gamma');
	assert.deepEqual([node.selectionStart, node.selectionEnd], [0, 5]);
	undo(node);
	assert.equal(node.value, 'alpha beta');
	assert.deepEqual(
		[node.selectionStart, node.selectionEnd, node.selectionDirection],
		[6, 10, 'backward']
	);
	key(node, 'y', { ctrlKey: true });
	assert.equal(node.value, 'alpha gamma');
});

test('record captures pre-DOM toolbar selection and preserves the requested result selection', () => {
	const { node, history } = setup('word');
	node.setSelectionRange(0, 4);
	history.record('**word**', 2, 6);
	// Simulate the model binding updating the DOM after record.
	node.value = '**word**';
	node.setSelectionRange(2, 6);
	undo(node);
	assert.equal(node.value, 'word');
	assert.deepEqual([node.selectionStart, node.selectionEnd], [0, 4]);
	redo(node);
	assert.equal(node.value, '**word**');
	assert.deepEqual([node.selectionStart, node.selectionEnd], [2, 6]);
});

test('editing after undo discards redo and supports Cmd+Z and Ctrl+Shift+Z', () => {
	const { node } = setup('');
	edit(node, 'one', 'insertFromPaste');
	edit(node, 'two', 'insertFromPaste');
	key(node, 'z', { metaKey: true });
	assert.equal(node.value, 'one');
	edit(node, 'three', 'insertFromPaste');
	key(node, 'z', { ctrlKey: true, shiftKey: true });
	assert.equal(node.value, 'onethree');
});

test('Write/Read remounts retain history and cleanup removes listeners', () => {
	const { node, history, cleanup } = setup('start');
	edit(node, ' end', 'insertFromPaste');
	node.setSelectionRange(3, 3);
	node.scrollTop = 90;
	cleanup();
	assert.equal(undo(node).defaultPrevented, false);
	const remounted = new Textarea('start end');
	history.attach(remounted);
	assert.equal(remounted.selectionStart, 3);
	assert.equal(remounted.scrollTop, 90);
	undo(remounted);
	assert.equal(remounted.value, 'start');
});

test('external replacements and explicit reset cannot undo into another document', () => {
	const { node, history, cleanup } = setup('old');
	edit(node, ' edit');
	node.value = 'imported';
	node.setSelectionRange(8, 8);
	edit(node, '!');
	undo(node);
	assert.equal(node.value, 'imported');
	undo(node);
	assert.equal(node.value, 'imported');
	history.reset('replacement');
	node.value = 'replacement';
	undo(node);
	assert.equal(node.value, 'replacement');
	cleanup();
	const another = new Textarea('different');
	history.attach(another);
	undo(another);
	assert.equal(another.value, 'different');
});

test('native beforeinput undo/redo uses the same history', () => {
	const { node } = setup('');
	edit(node, 'hello');
	for (const [inputType, expected] of [
		['historyUndo', ''],
		['historyRedo', 'hello']
	]) {
		const event = new FakeInputEvent('beforeinput', { inputType, cancelable: true });
		node.dispatchEvent(event);
		assert.equal(event.defaultPrevented, true);
		assert.equal(node.value, expected);
	}
});

test('composition is one undo step and hotkeys do not interrupt the IME', () => {
	const { node } = setup('');
	node.dispatchEvent(new Event('compositionstart'));
	edit(node, 'n', 'insertCompositionText', { isComposing: true });
	node.setSelectionRange(0, 1);
	edit(node, '你', 'insertCompositionText', { isComposing: true });
	assert.equal(undo(node).defaultPrevented, false);
	assert.equal(key(node, 'Tab').defaultPrevented, false);
	node.dispatchEvent(new Event('compositionend'));
	node.dispatchEvent(new FakeInputEvent('input', { inputType: 'insertText', data: '你' }));
	undo(node);
	assert.equal(node.value, '');
	redo(node);
	assert.equal(node.value, '你');
});

test('Tab inserts spaces at a plain-text caret, and indents every kind of list line', () => {
	assert.deepEqual(indentTextarea('abcd', 2, 2), {
		value: 'ab  cd',
		selectionStart: 4,
		selectionEnd: 4
	});
	for (const line of ['- ', '- child', '  + item', '* [ ] task', '12. item', '3) item']) {
		const result = indentTextarea(line, line.length, line.length);
		assert.equal(result.value, `  ${line}`);
		assert.equal(result.selectionStart, line.length + 2);
	}
	assert.deepEqual(indentTextarea('parent\n- ', 9, 9), {
		value: 'parent\n  - ',
		selectionStart: 11,
		selectionEnd: 11
	});
});

test('selected-line indentation excludes the unselected next line and preserves range anchors', () => {
	assert.deepEqual(indentTextarea('aa\nbb\ncc', 1, 6), {
		value: '  aa\n  bb\ncc',
		selectionStart: 3,
		selectionEnd: 10
	});
	assert.deepEqual(indentTextarea('aa\nbb\ncc', 0, 3), {
		value: '  aa\nbb\ncc',
		selectionStart: 2,
		selectionEnd: 5
	});
	assert.deepEqual(indentTextarea('  aa\n  bb\ncc', 3, 10, true), {
		value: 'aa\nbb\ncc',
		selectionStart: 1,
		selectionEnd: 6
	});
});

test('Shift+Tab removes two spaces, one space, or one tab without negative selections', () => {
	assert.deepEqual(indentTextarea('  word', 1, 1, true), {
		value: 'word',
		selectionStart: 0,
		selectionEnd: 0
	});
	assert.deepEqual(indentTextarea('\tword', 5, 5, true), {
		value: 'word',
		selectionStart: 4,
		selectionEnd: 4
	});
	assert.deepEqual(indentTextarea(' word', 5, 5, true), {
		value: 'word',
		selectionStart: 4,
		selectionEnd: 4
	});
	assert.deepEqual(indentTextarea('word', 2, 2, true), {
		value: 'word',
		selectionStart: 2,
		selectionEnd: 2
	});
});

test('auto-list continuation and Tab nesting are separate reversible input operations', () => {
	const { node } = setup('- parent');
	edit(node, '\n- ', 'insertReplacementText');
	assert.equal(key(node, 'Tab').defaultPrevented, true);
	assert.equal(node.value, '- parent\n  - ');
	undo(node);
	assert.equal(node.value, '- parent\n- ');
	undo(node);
	assert.equal(node.value, '- parent');
	redo(node);
	redo(node);
	key(node, 'Tab', { shiftKey: true });
	assert.equal(node.value, '- parent\n- ');
});

test('Escape releases the next Tab or Shift+Tab so keyboard focus can leave', () => {
	const { node } = setup('text');
	key(node, 'Escape');
	assert.equal(key(node, 'Tab').defaultPrevented, false);
	assert.equal(node.value, 'text');
	assert.equal(key(node, 'Tab').defaultPrevented, true);
	key(node, 'Escape');
	key(node, 'Shift', { shiftKey: true });
	assert.equal(key(node, 'Tab', { shiftKey: true }).defaultPrevented, false);
	key(node, 'Escape');
	key(node, 'ArrowLeft');
	assert.equal(key(node, 'Tab').defaultPrevented, true);
});

test('readonly, disabled, composing, Alt, and modified Tab events are left alone', () => {
	const { node } = setup('text');
	for (const field of ['readOnly', 'disabled']) {
		node[field] = true;
		assert.equal(undo(node).defaultPrevented, false);
		assert.equal(key(node, 'Tab').defaultPrevented, false);
		node[field] = false;
	}
	for (const modifiers of [
		{ ctrlKey: true },
		{ metaKey: true },
		{ altKey: true },
		{ isComposing: true },
		{ keyCode: 229 }
	]) {
		assert.equal(key(node, 'Tab', modifiers).defaultPrevented, false);
	}
	assert.equal(key(node, 'z', { ctrlKey: true, altKey: true }).defaultPrevented, false);
	assert.equal(node.value, 'text');
});

test('undo and indentation preserve scroll even when input listeners resize the textarea', () => {
	const { node } = setup('text');
	edit(node, '!');
	node.scrollTop = 240;
	node.scrollLeft = 18;
	node.addEventListener('input', () => {
		node.scrollTop = 0;
		node.scrollLeft = 0;
	});
	undo(node);
	assert.deepEqual([node.scrollTop, node.scrollLeft], [240, 18]);
	key(node, 'Tab');
	assert.deepEqual([node.scrollTop, node.scrollLeft], [240, 18]);
});

test('history evicts old steps by snapshot count and retained text budget', () => {
	const { node, history } = setup('');
	for (let i = 0; i < 100; i++) {
		history.record(String(i));
		node.value = String(i);
	}
	let changes = 0;
	for (let i = 0; i < 120; i++) {
		const old = node.value;
		undo(node);
		if (node.value !== old) changes++;
	}
	assert.equal(changes, 79);
	const big = setup('');
	for (let i = 0; i < 12; i++) {
		const value = String(i % 10).repeat(1_000_000);
		big.history.record(value);
		big.node.value = value;
	}
	changes = 0;
	for (let i = 0; i < 20; i++) {
		const old = big.node.value;
		undo(big.node);
		if (big.node.value !== old) changes++;
	}
	assert.equal(changes, 7);
});
