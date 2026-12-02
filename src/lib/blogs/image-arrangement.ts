import type { ImageLayoutAction, ImagePlacement } from './image-layout.ts';

type Options = {
	onSelect: (start: number) => void;
	canMove: (action: ImageLayoutAction) => boolean;
	onMove: (action: ImageLayoutAction) => void;
};

/** Pointer capture supports mouse, pen and touch; the toolbar provides keyboard alternatives. */
export function attachImageArrangement(node: HTMLElement, options: Options) {
	const cleanup: (() => void)[] = [];
	let stopDrag: (() => void) | undefined;
	for (const figure of node.querySelectorAll<HTMLElement>('figure[data-figure-start]')) {
		const source = Number(figure.dataset.figureStart);
		const image = figure.querySelector('img')!;
		const previousDraggable = image.getAttribute('draggable');
		image.draggable = false;
		const select = () => options.onSelect(source);
		figure.addEventListener('click', select);
		const handle = document.createElement('button');
		handle.type = 'button';
		handle.className = 'blog-image-move-handle';
		handle.textContent = '↕ Move';
		handle.setAttribute('aria-label', `Move image${image.alt ? `: ${image.alt}` : ''}`);
		handle.title = 'Drag beside an image to share a row, or above/below content to move.';
		handle.onfocus = select;
		figure.appendChild(handle);
		handle.onpointerdown = (event) => {
			if (event.button !== 0) return;
			event.preventDefault();
			stopDrag?.();
			select();
			handle.focus({ preventScroll: true });
			handle.setPointerCapture(event.pointerId);
			const pointerId = event.pointerId;
			const origin = { x: event.clientX, y: event.clientY };
			let point = origin;
			let moving = false;
			let action: ImageLayoutAction | null = null;
			let candidateKey = '';
			const marker = document.createElement('div');
			marker.className = 'blog-image-drop-marker';
			marker.setAttribute('aria-hidden', 'true');
			marker.hidden = true;
			document.body.appendChild(marker);
			const update = () => {
				const element = document.elementFromPoint(point.x, point.y);
				const target = element?.closest<HTMLElement>(
					'figure[data-figure-start], [data-block-start]'
				);
				if (!target || !node.contains(target) || target === figure || figure.contains(target)) {
					action = null;
					candidateKey = '';
					marker.hidden = true;
					return;
				}
				const rect = target.getBoundingClientRect();
				const isFigure = target.hasAttribute('data-figure-start');
				const middle =
					point.y > rect.top + rect.height * 0.25 && point.y < rect.bottom - rect.height * 0.25;
				const beside = isFigure && middle;
				const placement: ImagePlacement = beside
					? point.x < rect.left + rect.width / 2
						? 'beside-before'
						: 'beside-after'
					: point.y < rect.top + rect.height / 2
						? 'before'
						: 'after';
				const destination = Number(target.dataset.figureStart ?? target.dataset.blockStart);
				const key = `${destination}:${placement}`;
				if (key !== candidateKey) {
					candidateKey = key;
					const candidate: ImageLayoutAction = {
						kind: 'move',
						source,
						target: destination,
						placement
					};
					action = options.canMove(candidate) ? candidate : null;
				}
				marker.hidden = !action;
				if (!action) return;
				marker.textContent = beside
					? 'Place beside'
					: placement === 'before'
						? 'Move above'
						: 'Move below';
				marker.classList.toggle('beside', beside);
				marker.style.left = `${beside && placement === 'beside-after' ? rect.left + rect.width / 2 : rect.left}px`;
				marker.style.top = `${beside || placement === 'before' ? rect.top : rect.bottom}px`;
				marker.style.width = `${beside ? rect.width / 2 : rect.width}px`;
				marker.style.height = `${beside ? rect.height : 0}px`;
			};
			const move = (event: PointerEvent) => {
				if (event.pointerId !== pointerId) return;
				point = { x: event.clientX, y: event.clientY };
				if (!moving && Math.hypot(point.x - origin.x, point.y - origin.y) < 5) return;
				moving = true;
				figure.classList.add('is-moving');
				update();
			};
			let frame = 0;
			const scroll = () => {
				if (moving) {
					const delta = point.y < 90 ? -12 : point.y > window.innerHeight - 70 ? 12 : 0;
					if (delta) {
						window.scrollBy(0, delta);
						update();
					}
				}
				frame = requestAnimationFrame(scroll);
			};
			const stop = () => {
				cancelAnimationFrame(frame);
				marker.remove();
				figure.classList.remove('is-moving');
				handle.removeEventListener('pointermove', move);
				handle.removeEventListener('pointerup', finish);
				handle.removeEventListener('pointercancel', stop);
				handle.removeEventListener('lostpointercapture', stop);
				window.removeEventListener('keydown', escape);
				window.removeEventListener('blur', stop);
				if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
				stopDrag = undefined;
			};
			const finish = (event: PointerEvent) => {
				if (event.pointerId !== pointerId) return;
				const result = moving ? action : null;
				stop();
				if (result) options.onMove(result);
			};
			const escape = (event: KeyboardEvent) => {
				if (event.key === 'Escape') {
					event.preventDefault();
					stop();
				}
			};
			handle.addEventListener('pointermove', move);
			handle.addEventListener('pointerup', finish);
			handle.addEventListener('pointercancel', stop);
			handle.addEventListener('lostpointercapture', stop);
			window.addEventListener('keydown', escape);
			window.addEventListener('blur', stop);
			stopDrag = stop;
			frame = requestAnimationFrame(scroll);
		};
		cleanup.push(() => {
			figure.removeEventListener('click', select);
			handle.remove();
			if (previousDraggable === null) image.removeAttribute('draggable');
			else image.setAttribute('draggable', previousDraggable);
		});
	}
	return () => {
		stopDrag?.();
		cleanup.forEach((dispose) => dispose());
	};
}
