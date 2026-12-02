/** Measure outside the document flow so resizing never collapses the active editor. */
export function resizeTextarea(editor: HTMLTextAreaElement, minimumHeight: number): void {
	if (!editor.offsetParent) return;
	const document = editor.ownerDocument;
	const style = document.defaultView!.getComputedStyle(editor);
	const measure = editor.cloneNode(false) as HTMLTextAreaElement;
	measure.removeAttribute('id');
	measure.removeAttribute('name');
	measure.setAttribute('aria-hidden', 'true');
	measure.tabIndex = -1;
	measure.value = editor.value;
	Object.assign(measure.style, {
		position: 'fixed',
		top: '0',
		left: '0',
		visibility: 'hidden',
		pointerEvents: 'none',
		boxSizing: 'border-box',
		width: `${editor.getBoundingClientRect().width}px`,
		height: '0',
		minHeight: '0',
		maxHeight: 'none',
		overflow: 'hidden'
	});
	editor.parentElement!.appendChild(measure);
	try {
		const border = parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth);
		const height = Math.max(minimumHeight, Math.ceil(measure.scrollHeight + border));
		if (editor.offsetHeight !== height) editor.style.height = `${height}px`;
	} finally {
		measure.remove();
	}
}
