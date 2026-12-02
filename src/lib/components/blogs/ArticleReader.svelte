<script lang="ts">
	import { resolve } from '$app/paths';
	import type { Note } from '$lib/types/quiz';
	import { parseBlogContent, type BlogDocument } from '$lib/blogs/model';
	import { readingMinutes } from '$lib/blogs/render';
	import { snapshotFromNote, type BlogSnapshot } from '$lib/blogs/sync-model';
	import ArticleBody from './ArticleBody.svelte';
	let {
		note,
		canEdit = false,
		onEdit
	}: { note: Note; canEdit?: boolean; onEdit?: (snapshot: BlogSnapshot) => void } = $props();
	// Server-rendered derived values are getters. Parse embedded image data once per content value.
	let parsedContent: string | undefined;
	let parsedDocument: BlogDocument;
	function cachedDocument(content: string) {
		if (content !== parsedContent) {
			parsedDocument = parseBlogContent(content);
			parsedContent = content;
		}
		return parsedDocument;
	}
	const title = $derived(note.title);
	const category = $derived(note.category);
	const pinned = $derived(note.pinned);
	const document = $derived(cachedDocument(note.content));
	const minutes = $derived(readingMinutes(document.markdown));
	const date = $derived(
		new Date(note.created_at).toLocaleDateString('en-US', {
			month: 'long',
			day: 'numeric',
			year: 'numeric',
			timeZone: 'UTC'
		})
	);
	function edit(event: MouseEvent) {
		if (
			!onEdit ||
			event.button !== 0 ||
			event.ctrlKey ||
			event.metaKey ||
			event.shiftKey ||
			event.altKey
		)
			return;
		event.preventDefault();
		onEdit(snapshotFromNote(note));
	}
</script>

<svelte:head
	><title>{title || 'Untitled post'} — Labbook</title><meta
		name="description"
		content={document.description || title}
	/></svelte:head
>
<article class="blog-article">
	<div class="blog-article-topline">
		<a class="blog-back" href={resolve('/blogs')}><span aria-hidden="true">←</span> All posts</a
		>{#if canEdit}<a
				class="blog-button"
				href={resolve(`/blogs/${encodeURIComponent(note.id)}?edit=1` as '/blogs')}
				data-sveltekit-preload-data="off"
				onclick={edit}>Edit post <span aria-hidden="true">↗</span></a
			>{/if}
	</div>
	<header class="blog-article-header">
		<p class="blog-eyebrow">
			{category || 'General'}{#if pinned}<span class="blog-header-pin"> / Pinned</span>{/if}
		</p>
		<h1>{title || 'Untitled post'}</h1>
		{#if document.description}<p class="blog-deck">{document.description}</p>{/if}
		<div class="blog-article-meta">
			<time datetime={note.created_at}>{date}</time><span aria-hidden="true">·</span><span
				>{minutes} min read</span
			>{#if document.author}<span aria-hidden="true">·</span><span>{document.author}</span>{/if}
		</div>
	</header>
	<ArticleBody {document} />
	<footer class="blog-article-footer">
		<a href={resolve('/blogs')}>← Back to all posts</a><span>Labbook / {category || 'General'}</span
		>
	</footer>
</article>
