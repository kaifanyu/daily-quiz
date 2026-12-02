<script lang="ts">
	import { page } from '$app/state';
	import { replaceState } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { serializeBlogContent } from '$lib/blogs/model';
	import type { BlogSnapshot } from '$lib/blogs/sync-model';
	import type { PageData } from './$types';
	import ArticleEditor from '$lib/components/blogs/ArticleEditor.svelte';
	import ArticleReader from '$lib/components/blogs/ArticleReader.svelte';
	let { data }: { data: PageData } = $props();
	let displayedNote = $derived(data.note);
	const editing = $derived(
		data.notebookAccess.canEdit &&
			(page.state.blogView?.id === data.note.id
				? page.state.blogView.editing
				: page.url.searchParams.get('edit') === '1')
	);
	function switchView(snapshot: BlogSnapshot, edit: boolean) {
		// A confirmed local snapshot can change views without reloading megabytes
		// of page data or losing the saved text to a failed navigation request.
		displayedNote = {
			...displayedNote,
			id: snapshot.id,
			title: snapshot.title,
			category: snapshot.category,
			pinned: snapshot.pinned,
			updated_at: snapshot.updated_at,
			content: serializeBlogContent(snapshot.document)
		};
		const next = new URL(window.location.href);
		if (edit) next.searchParams.set('edit', '1');
		else next.searchParams.delete('edit');
		replaceState(resolve(`${next.pathname}${next.search}${next.hash}` as '/'), {
			...page.state,
			blogView: { id: snapshot.id, editing: edit }
		});
	}
</script>

{#key `${data.note.id}:${editing}`}
	{#if editing}<ArticleEditor note={displayedNote} />{:else}<ArticleReader
			note={displayedNote}
			canEdit={data.notebookAccess.canEdit}
			onEdit={(snapshot) => switchView(snapshot, true)}
		/>{/if}
{/key}
