<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { resolve } from '$app/paths';
	import { boardPins, fitCamera, threadPath, zoomAt, type Board, type Camera } from './board';
	import MarkdownContent from './MarkdownContent.svelte';
	import Icon from './Icon.svelte';
	import { loadKatex } from '$lib/labbook/editor';
	import './corkboard.css';
	let {
		board,
		boardId = 'default',
		canEdit = false,
		published = false
	}: { board: Board; boardId?: string; canEdit?: boolean; published?: boolean } = $props();
	// svelte-ignore state_referenced_locally
	let camera = $state<Camera>({ ...board.camera });
	let reading = $state(false);
	let mathReady = $state(false);
	let ready = $state(false);
	// Public overviews can fit large boards; this camera is never written to a draft.
	const minimumZoom = 0.0001;
	let viewport: HTMLDivElement;
	let pan: { id: number; x: number; y: number; camera: Camera } | null = null;
	let moved = false;
	const pins = $derived(boardPins(board));
	const pinMap = $derived(new Map(pins.map((pin) => [pin.id, pin])));
	function fit() {
		camera = fitCamera(board.cards, viewport.clientWidth, viewport.clientHeight, minimumZoom);
	}
	function zoom(factor: number) {
		camera = zoomAt(
			camera,
			camera.zoom * factor,
			{
				x: viewport.clientWidth / 2,
				y: viewport.clientHeight / 2
			},
			minimumZoom
		);
	}
	async function readCard(event: MouseEvent | KeyboardEvent, index: number) {
		event.preventDefault();
		if (event instanceof MouseEvent && event.detail > 0 && moved) return;
		reading = true;
		await tick();
		document.getElementById(`public-card-${index}`)?.focus();
	}
	function attachViewport(node: HTMLDivElement) {
		viewport = node;
		const wheel = (event: WheelEvent) => {
			if ((event.target as Element).closest('[data-chrome]')) return;
			event.preventDefault();
			const rect = node.getBoundingClientRect();
			camera = zoomAt(
				camera,
				camera.zoom * Math.exp(-event.deltaY * 0.002),
				{
					x: event.clientX - rect.left,
					y: event.clientY - rect.top
				},
				minimumZoom
			);
		};
		node.addEventListener('wheel', wheel, { passive: false });
		fit();
		return () => node.removeEventListener('wheel', wheel);
	}
	onMount(() => {
		ready = true;
		let disposed = false;
		void loadKatex()
			.then(() => {
				if (!disposed) mathReady = true;
			})
			.catch(() => {});
		return () => {
			disposed = true;
		};
	});
</script>

<svelte:head><link rel="stylesheet" href="/labbook/vendor/katex/katex.min.css" /></svelte:head>
<section class="corkboard public-corkboard" aria-label="Published corkboard">
	<header class="board-header">
		<div class="board-identity">
			<a
				class="board-icon-button"
				href={resolve('/corkboard')}
				aria-label="Back to corkboards"
				title="Back to corkboards"><Icon name="back" /></a
			>
			<div class="board-heading">
				<h1 class="public-board-name">{board.name}</h1>
				<p class="save-status">
					{published ? 'Public corkboard · Read only' : 'No board published yet'}
				</p>
			</div>
		</div>
		<div class="board-file-actions">
			<button
				class="board-button text-action"
				aria-pressed={reading}
				disabled={!ready}
				onclick={() => {
					reading = !reading;
				}}>{reading ? 'Show board' : 'Read all cards'}</button
			>
			{#if canEdit}<a
					class="board-button text-action"
					href={resolve('/corkboard/[id]', { id: boardId })}>Edit board</a
				>{/if}
		</div>
	</header>
	<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions (This canvas implements keyboard panning and zoom controls; Read all cards provides a standard document view.) -->
	<div
		class="board-viewport public-viewport"
		hidden={reading}
		{@attach attachViewport}
		role="application"
		aria-label="Published board canvas"
		tabindex="0"
		style:background-position={`${camera.x}px ${camera.y}px`}
		style:background-size={`${768 * camera.zoom}px`}
		onpointerdown={(event) => {
			if (
				![0, 1, 2].includes(event.button) ||
				pan ||
				(event.target as Element).closest('[data-chrome]')
			)
				return;
			moved = false;
			pan = { id: event.pointerId, x: event.clientX, y: event.clientY, camera: { ...camera } };
		}}
		onpointermove={(event) => {
			if (!pan || pan.id !== event.pointerId) return;
			const dx = event.clientX - pan.x,
				dy = event.clientY - pan.y;
			if (Math.hypot(dx, dy) < 4 && !moved) return;
			moved = true;
			viewport.setPointerCapture(event.pointerId);
			camera = { ...camera, x: pan.camera.x + dx, y: pan.camera.y + dy };
		}}
		onpointerup={(event) => {
			if (pan?.id !== event.pointerId) return;
			pan = null;
			if (viewport.hasPointerCapture(event.pointerId))
				viewport.releasePointerCapture(event.pointerId);
		}}
		onpointercancel={() => {
			pan = null;
		}}
		onlostpointercapture={() => {
			pan = null;
		}}
		onkeydown={(event) => {
			if (event.target !== viewport) return;
			if (event.key.startsWith('Arrow')) {
				event.preventDefault();
				camera.x += event.key === 'ArrowLeft' ? 50 : event.key === 'ArrowRight' ? -50 : 0;
				camera.y += event.key === 'ArrowUp' ? 50 : event.key === 'ArrowDown' ? -50 : 0;
			} else if (event.key === '1') fit();
		}}
	>
		<div
			class="board-stage"
			style:transform={`translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})`}
		>
			{#each board.cards as card, index (card.id)}
				<div
					class={['board-card', { frameless: card.kind === 'image' && card.showFrame === false }]}
					data-color={card.color}
					data-kind={card.kind}
					style:left={`${card.x}px`}
					style:top={`${card.y}px`}
					style:width={`${card.width}px`}
					style:height={`${card.height}px`}
				>
					<div
						class="card-face"
						role="button"
						tabindex="0"
						aria-label={`Read ${card.title || 'untitled card'}`}
						aria-disabled={!ready}
						onkeydown={(event) => {
							if (event.key === 'Enter' || event.key === ' ') void readCard(event, index);
						}}
						onclick={(event) => void readCard(event, index)}
					>
						{#if card.kind === 'image'}<img
								class="pinned-image"
								src={card.image}
								alt={card.text || card.title || 'Pinned image'}
								draggable="false"
							/>{/if}
						{#if card.kind !== 'image' || card.showFrame !== false}<strong class="card-title"
								>{card.title}</strong
							>{/if}
						{#if card.kind !== 'image'}<div class="card-text" inert>
								<MarkdownContent source={card.text} attachments={card.attachments} {mathReady} />
							</div>{/if}
					</div>
				</div>
			{/each}
			<svg class="thread-layer" aria-label="Red thread connections">
				{#each board.threads as thread (thread.id)}
					{@const from = pinMap.get(thread.from)}{@const to = pinMap.get(thread.to)}
					{#if from && to}<path class="thread-shadow" d={threadPath(from.point, to.point)} /><path
							class="red-thread"
							d={threadPath(from.point, to.point)}
						/>{/if}
				{/each}
			</svg>
			{#each pins as pin (pin.id)}
				{@const card = board.cards.find((item) => item.id === pin.cardId)}
				{#if card?.kind !== 'image' || card.showPin !== false}
					<span
						class="card-pin"
						style:left={`${pin.point.x - 22}px`}
						style:top={`${pin.point.y - 29}px`}
						><img src="/corkboard/pin.png" alt="" draggable="false" /></span
					>
				{/if}
			{/each}
		</div>
		{#if !board.cards.length}<div class="board-empty">
				<h2>{published ? 'This board is empty.' : 'The corkboard is on its way.'}</h2>
				<p>
					{published
						? 'There are no cards to read yet.'
						: 'Cards and images will appear here when the owner saves them to the website.'}
				</p>
			</div>{/if}
		<div class="public-view-controls" data-chrome aria-label="Canvas zoom">
			<button
				class="board-icon-button"
				aria-label="Zoom out"
				disabled={!ready}
				onclick={() => zoom(1 / 1.2)}><Icon name="minus" /></button
			>
			<button class="board-button" aria-label="Fit board to screen" disabled={!ready} onclick={fit}
				>Fit board</button
			>
			<button
				class="board-icon-button"
				aria-label="Zoom in"
				disabled={!ready}
				onclick={() => zoom(1.2)}><Icon name="plus" /></button
			>
		</div>
		<p class="public-board-hint">Drag to explore · Scroll to zoom · Select a card to read</p>
	</div>
	<section class="public-card-list" hidden={!reading} aria-label="All corkboard contents">
		{#each board.cards as card, index (card.id)}
			<article id={`public-card-${index}`} tabindex="-1">
				<h2>{card.title || (card.kind === 'image' ? 'Image' : 'Untitled card')}</h2>
				{#if card.kind === 'image'}<img
						src={card.image}
						alt={card.text || card.title || 'Pinned image'}
					/>{/if}
				<MarkdownContent source={card.text} attachments={card.attachments} {mathReady} />
				{#if card.url}
					<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- Board validation restricts source links to absolute HTTP(S) URLs. -->
					<a href={card.url} target="_blank" rel="noopener noreferrer">Open linked source</a>{/if}
			</article>
		{:else}<p>No cards have been published.</p>{/each}
	</section>
</section>
