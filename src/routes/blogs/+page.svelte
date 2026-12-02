<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { createBlogPost } from '$lib/blogs/create';
	import type { PageData } from './$types';
	let { data }: { data: PageData } = $props();
	let query = $state('');
	let category = $state('All');
	let creating = $state(false);
	let error = $state('');
	const categories = $derived(
		[...new Set(data.notes.map((post) => post.category || 'General'))].sort()
	);
	const posts = $derived(
		data.notes
			.filter(
				(post) =>
					(category === 'All' || (post.category || 'General') === category) &&
					(!query.trim() ||
						`${post.title} ${post.category}`.toLowerCase().includes(query.trim().toLowerCase()))
			)
			.sort(
				(a, b) => Number(b.pinned) - Number(a.pinned) || b.updated_at.localeCompare(a.updated_at)
			)
	);
	const date = (value: string) =>
		new Date(value).toLocaleDateString('en-US', {
			month: 'long',
			day: 'numeric',
			year: 'numeric',
			timeZone: 'UTC'
		});
	async function createPost() {
		if (!data.notebookAccess.canEdit || creating) return;
		creating = true;
		error = '';
		try {
			const id = await createBlogPost(category === 'All' ? 'General' : category);
			await goto(resolve(`/blogs/${encodeURIComponent(id)}?edit=1` as '/blogs'));
		} catch (reason) {
			error = reason instanceof Error ? reason.message : 'The post could not be created.';
		} finally {
			creating = false;
		}
	}
</script>

<svelte:head
	><title>Blogs — Labbook</title><meta
		name="description"
		content="Blog posts on Labbook."
	/></svelte:head
>

<section class="blog-index">
	<header class="blog-index-header">
		<h1>Blogs</h1>
		{#if data.notebookAccess.canEdit && data.configured}<button
				class="blog-button primary"
				onclick={createPost}
				disabled={creating}>{creating ? 'Creating…' : '+ New post'}</button
			>{/if}
	</header>
	{#if error}<p class="blog-notice error" role="alert">{error}</p>{/if}
	<div class="blog-index-tools">
		<div class="blog-filters" aria-label="Post categories">
			<button
				class:active={category === 'All'}
				aria-pressed={category === 'All'}
				onclick={() => (category = 'All')}>All posts <span>{data.notes.length}</span></button
			>
			{#each categories as item (item)}<button
					class:active={category === item}
					aria-pressed={category === item}
					onclick={() => (category = item)}>{item}</button
				>{/each}
		</div>
		<label class="blog-search"
			><span class="blog-sr-only">Search blog posts</span><svg
				viewBox="0 0 24 24"
				aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4.5 4.5" /></svg
			><input type="search" bind:value={query} placeholder="Search posts…" /></label
		>
	</div>
	<div class="blog-post-list">
		{#each posts as post (post.id)}
			<a class="blog-post-card" href={resolve('/blogs/[id]', { id: post.id })}>
				<div class="blog-card-meta">
					<span>{post.category || 'General'}</span>{#if post.pinned}<span class="blog-pinned"
							>Pinned</span
						>{/if}<time datetime={post.created_at}>{date(post.created_at)}</time>
				</div>
				<h2>{post.title || 'Untitled post'}</h2>
				{#if post.description}<p class="blog-card-description">{post.description}</p>{/if}
				<div class="blog-card-footer">
					<span
						>{post.readTime} min read{#if post.author}
							&middot; {post.author}{/if}</span
					><span aria-hidden="true">↗</span>
				</div>
			</a>
		{:else}
			<div class="blog-empty">
				<h2>
					{data.notes.length ? 'No posts match your search.' : 'No posts yet.'}
				</h2>
				{#if data.notes.length}<p>Try another word or choose a different category.</p>
				{:else if data.notebookAccess.canEdit && data.configured}<p>
						Select New post to create one.
					</p>{/if}
			</div>
		{/each}
	</div>
</section>
