<script lang="ts">
	import { renderMarkdown } from '$lib/labbook/editor';
	import type { BoardCard } from './board';
	let {
		source,
		attachments,
		mathReady
	}: {
		source: string;
		attachments?: BoardCard['attachments'];
		mathReady: boolean;
	} = $props();
</script>

<div class="board-markdown">
	{#key mathReady}
		<!-- eslint-disable-next-line svelte/no-at-html-tags -- The shared Labbook renderer escapes HTML and validates links and embedded images. -->
		{@html renderMarkdown(source, attachments)}
	{/key}
</div>
