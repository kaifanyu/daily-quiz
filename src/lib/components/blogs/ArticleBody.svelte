<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { browser } from '$app/environment';
	import { loadKatex } from '$lib/labbook/editor';
	import { renderBlog } from '$lib/blogs/render';
	import type { BlogDocument } from '$lib/blogs/model';
	import { attachImageResizing, type ImageResize } from '$lib/labbook/image-resize';
	import { attachImageArrangement } from '$lib/blogs/image-arrangement';
	import { arrangeBlogImage, type ImageLayoutAction } from '$lib/blogs/image-layout';
	import '$lib/labbook/image-resize.css';
	let {
		document,
		showContents = true,
		onImageResize,
		onImageLayout,
		onImageSelect,
		selectedImage = null
	}: {
		document: BlogDocument;
		showContents?: boolean;
		onImageResize?: (resize: ImageResize) => void;
		onImageLayout?: (action: ImageLayoutAction, source: string) => void;
		onImageSelect?: (start: number) => void;
		selectedImage?: number | null;
	} = $props();
	let mathReady = $state(false);
	let mathError = $state('');
	// Server-derived getters can be read repeatedly by the template. Render the
	// image-heavy HTML once per request while retaining reactive client previews.
	const serverRendered = browser
		? undefined
		: untrack(() =>
				renderBlog(document.markdown, document.attachments, !!onImageResize || !!onImageLayout)
			);
	const rendered = $derived.by(() => {
		void mathReady;
		return (
			serverRendered ??
			renderBlog(document.markdown, document.attachments, !!onImageResize || !!onImageLayout)
		);
	});
	onMount(() => {
		let active = true;
		loadKatex()
			.then(() => {
				if (active) mathReady = true;
			})
			.catch(() => {
				if (active) mathError = 'Equations could not load. Their LaTeX source is shown below.';
			});
		return () => {
			active = false;
		};
	});
</script>

<!-- eslint-disable svelte/no-at-html-tags -- renderBlog escapes all user HTML and validates image/link URLs; KaTeX runs with trust:false. -->
<svelte:head><link rel="stylesheet" href="/labbook/vendor/katex/katex.min.css" /></svelte:head>
{#if showContents && rendered.headings.length}
	<details class="blog-toc" open>
		<summary
			><span>Table of contents</span><span class="blog-toc-count"
				>{rendered.headings.length} sections</span
			></summary
		>
		<nav aria-label="Article table of contents">
			<ol>
				{#each rendered.headings as heading (heading.id)}<li class:nested={heading.level > 2}>
						<a href={`#${heading.id}`}>{heading.text}</a>
					</li>{/each}
			</ol>
		</nav>
	</details>
{/if}
{#if mathError}<p class="blog-notice" role="status">{mathError}</p>{/if}
<div
	class="blog-prose"
	{@attach (node) => {
		void rendered.html;
		const detachResize = onImageResize ? attachImageResizing(node, onImageResize) : undefined;
		const source = document.markdown;
		const blocks = rendered.blocks;
		const detachArrangement = onImageLayout
			? attachImageArrangement(node, {
					onSelect: (start) => onImageSelect?.(start),
					canMove: (action) => !!arrangeBlogImage(source, blocks, action),
					onMove: (action) => onImageLayout?.(action, source)
				})
			: undefined;
		return () => {
			detachArrangement?.();
			detachResize?.();
		};
	}}
	{@attach (node) => {
		void rendered.html;
		for (const figure of node.querySelectorAll<HTMLElement>('figure[data-figure-start]')) {
			figure.classList.toggle('is-selected', Number(figure.dataset.figureStart) === selectedImage);
		}
	}}
>
	{#if document.markdown.trim()}{@html rendered.html}{:else}<p class="blog-prose-empty">
			The story starts here.
		</p>{/if}
</div>
