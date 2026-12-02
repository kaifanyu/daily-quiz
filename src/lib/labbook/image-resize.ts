export type ImageResize = { start: number; end: number; width: number };

/** Store sizing alongside the image, preserving its URL, title, and alt text. */
export function resizedImageMarkdown(source: string, { start, end, width }: ImageResize) {
	if (
		!Number.isInteger(start) ||
		!Number.isInteger(end) ||
		start < 0 ||
		end > source.length ||
		end <= start ||
		!Number.isFinite(width)
	)
		return source;
	const image = source.slice(start, end);
	if (!image.startsWith('![')) return source;
	const markup = image.replace(/\{width=\d{1,4}\}$/, '');
	return (
		source.slice(0, start) +
		markup +
		`{width=${Math.max(48, Math.min(2400, Math.round(width)))}}` +
		source.slice(end)
	);
}

/** Attach controls only to the renderer's images, never HTML supplied by the author. */
export function attachImageResizing(node: HTMLElement, onResize: (resize: ImageResize) => void) {
	const cleanups: (() => void)[] = [];
	for (const image of node.querySelectorAll<HTMLImageElement>('img[data-image-start]')) {
		const frame = document.createElement('span');
		frame.className = 'markdown-image-resizer';
		const margins = getComputedStyle(image);
		frame.style.margin = `${margins.marginTop} auto ${margins.marginBottom}`;
		const initialWidth = image.getBoundingClientRect().width;
		frame.style.width = Number(image.getAttribute('width'))
			? `${image.getAttribute('width')}px`
			: initialWidth
				? `${initialWidth}px`
				: '100%';
		image.parentNode!.insertBefore(frame, image);
		frame.appendChild(image);
		const handle = document.createElement('button');
		handle.type = 'button';
		handle.className = 'markdown-image-resize-handle';
		handle.setAttribute('aria-label', `Resize image${image.alt ? `: ${image.alt}` : ''}`);
		handle.title = 'Drag to resize. Arrow keys adjust size; Shift adjusts by 10 pixels.';
		const label = document.createElement('span');
		label.className = 'markdown-image-size';
		label.setAttribute('aria-hidden', 'true');
		frame.appendChild(handle);
		frame.appendChild(label);
		const bounds = () => Math.min(2400, frame.parentElement!.clientWidth);
		const setWidth = (width: number) => {
			const next = Math.round(Math.max(Math.min(48, bounds()), Math.min(bounds(), width)));
			frame.style.width = `${next}px`;
			label.textContent = `${next} px`;
			return next;
		};
		const commit = (width: number) => {
			const focused = document.activeElement === handle;
			onResize({
				start: Number(image.dataset.imageStart),
				end: Number(image.dataset.imageEnd),
				width
			});
			if (focused)
				queueMicrotask(() => {
					if (document.activeElement === document.body) {
						node
							.querySelector<HTMLImageElement>(
								`img[data-image-start="${image.dataset.imageStart}"]`
							)
							?.parentElement?.querySelector<HTMLButtonElement>('.markdown-image-resize-handle')
							?.focus({ preventScroll: true });
					}
				});
		};
		let drag:
			| { id: number; x: number; y: number; width: number; ratio: number; original: string }
			| undefined;
		const cancel = () => {
			if (!drag) return;
			frame.style.width = drag.original;
			const id = drag.id;
			drag = undefined;
			frame.classList.remove('is-resizing');
			if (handle.hasPointerCapture(id)) handle.releasePointerCapture(id);
		};
		handle.onpointerdown = (event) => {
			if (event.button !== 0 || drag) return;
			event.preventDefault();
			handle.focus({ preventScroll: true });
			const rect = image.getBoundingClientRect();
			drag = {
				id: event.pointerId,
				x: event.clientX,
				y: event.clientY,
				width: rect.width,
				ratio: rect.width / (rect.height || 1),
				original: frame.style.width
			};
			handle.setPointerCapture(event.pointerId);
			frame.classList.add('is-resizing');
			label.textContent = `${Math.round(rect.width)} px`;
		};
		handle.onpointermove = (event) => {
			if (!drag || event.pointerId !== drag.id) return;
			// Images stay centered, so a horizontal edge drag changes both halves.
			const horizontal = (event.clientX - drag.x) * 2;
			const vertical = (event.clientY - drag.y) * drag.ratio;
			setWidth(drag.width + (Math.abs(horizontal) >= Math.abs(vertical) ? horizontal : vertical));
		};
		handle.onpointerup = (event) => {
			if (!drag || event.pointerId !== drag.id) return;
			const before = drag.width;
			const width = image.getBoundingClientRect().width;
			drag = undefined;
			frame.classList.remove('is-resizing');
			handle.releasePointerCapture(event.pointerId);
			if (Math.abs(width - before) >= 1) commit(width);
		};
		handle.onpointercancel = cancel;
		handle.onlostpointercapture = cancel;
		handle.onkeydown = (event) => {
			if (event.key === 'Escape') {
				event.preventDefault();
				cancel();
			} else if (!drag && ['ArrowLeft', 'ArrowDown', 'ArrowRight', 'ArrowUp'].includes(event.key)) {
				event.preventDefault();
				const delta =
					(event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? -1 : 1) *
					(event.shiftKey ? 10 : 1);
				commit(setWidth(image.getBoundingClientRect().width + delta));
			}
		};
		cleanups.push(() => {
			cancel();
			frame.parentNode?.replaceChild(image, frame);
		});
	}
	return () => cleanups.forEach((cleanup) => cleanup());
}
