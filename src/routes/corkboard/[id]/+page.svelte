<script lang="ts">
	import Corkboard from '$lib/corkboard/Corkboard.svelte';
	import CorkboardViewer from '$lib/corkboard/CorkboardViewer.svelte';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { emptyBoard } from '$lib/corkboard/board';
	import type { PageData } from './$types';
	let { data }: { data: PageData } = $props();
</script>

<svelte:head>
	<title>{data.published?.board.name || 'Corkboard'} · Labbook</title>
	<meta
		name="description"
		content="A corkboard for your reading. Pin papers, collect notes, and connect ideas with red thread."
	/>
</svelte:head>

{#key `${data.boardId}-${data.published?.revision ?? 'error'}-${data.notebookAccess.canEdit}-${page.url.searchParams.get('view')}`}
	{#if data.notebookAccess.canEdit && page.url.searchParams.get('view') !== 'public'}
		<Corkboard boardId={data.boardId} published={data.published} loadError={data.boardError} />
	{:else if data.boardError}
		<div class="corkboard">
			<p class="board-publishing" role="alert">
				{data.boardError}
				<a href={resolve('/corkboard/[id]', { id: data.boardId })} data-sveltekit-reload
					>Reload board</a
				>
			</p>
		</div>
	{:else}
		<CorkboardViewer
			boardId={data.boardId}
			board={data.published?.board ?? emptyBoard()}
			canEdit={data.notebookAccess.canEdit}
			published={(data.published?.revision ?? 0) > 0}
		/>
	{/if}
{/key}
