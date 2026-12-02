<script lang="ts">
	import { onMount } from 'svelte';
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import Icon from '$lib/corkboard/Icon.svelte';
	import { loadWebsiteDraft } from '$lib/corkboard/draft';
	import { loadBoard } from '$lib/corkboard/board';
	import { summarizeBoard, type BoardSummary } from '$lib/corkboard/collection';
	import '$lib/components/labbook/labbook.css';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	let query = $state('');
	let sort = $state('updated');
	let creating = $state(false);
	let submitting = $state(false);
	let ready = $state(false);
	let browserBoard = $state<BoardSummary | null>(null);
	const boards = $derived(
		browserBoard && !data.boards.some((board) => board.id === 'default')
			? [...data.boards, browserBoard]
			: data.boards
	);
	const filtered = $derived(
		boards
			.filter((board) => board.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
			.toSorted((a, b) =>
				sort === 'name' ? a.name.localeCompare(b.name) : b.updatedAt.localeCompare(a.updatedAt)
			)
	);

	function startCreating() {
		creating = true;
	}
	function focusName(node: HTMLInputElement) {
		node.focus();
	}
	function dateLabel(value: string) {
		return new Intl.DateTimeFormat('en', {
			month: 'short',
			day: 'numeric',
			year: 'numeric',
			timeZone: 'UTC'
		}).format(new Date(value));
	}
	onMount(() => {
		ready = true;
		if (!data.notebookAccess.canEdit || data.boards.some((board) => board.id === 'default')) return;
		let disposed = false;
		void (async () => {
			try {
				const draft = await loadWebsiteDraft();
				const legacy = draft ? null : await loadBoard();
				const saved = draft ?? (legacy?.cards.length ? { revision: 0, board: legacy } : null);
				if (!disposed && saved) browserBoard = summarizeBoard('default', saved, '');
			} catch {
				/* The saved collection remains available when browser storage is disabled. */
			}
		})();
		return () => {
			disposed = true;
		};
	});
</script>

<svelte:head>
	<title>Corkboards · Labbook</title>
	<meta
		name="description"
		content="Your collection of corkboards. Gather papers, notes, and images around each idea."
	/>
</svelte:head>

<div class="labbook corkboard-library">
	<div class="dashboard">
		<section class="dashboard-heading" aria-labelledby="dashboard-title">
			<div>
				<h1 id="dashboard-title">Your corkboards.</h1>
				<p>A board for every idea. Pin your research and follow the connections.</p>
			</div>
			{#if data.notebookAccess.canEdit}
				<button
					class="primary-button"
					disabled={!ready}
					onclick={startCreating}
					aria-expanded={creating || !!form?.message}
					aria-controls="new-corkboard"><Icon name="plus" size={16} />New corkboard</button
				>
			{/if}
		</section>

		{#if data.notebookAccess.canEdit && (creating || form?.message)}
			<form
				id="new-corkboard"
				class="new-corkboard"
				method="POST"
				action="?/create"
				use:enhance={() => {
					submitting = true;
					return async ({ update }) => {
						try {
							await update();
						} finally {
							submitting = false;
						}
					};
				}}
			>
				<div class="name-field">
					<label for="corkboard-name">Corkboard name</label>
					<input
						id="corkboard-name"
						{@attach focusName}
						name="name"
						value={form?.name ?? ''}
						required
						maxlength="100"
						placeholder="e.g. Machine learning reading"
						disabled={submitting}
						aria-describedby={form?.message ? 'create-error' : undefined}
					/>
				</div>
				<div class="create-actions">
					<button type="submit" class="primary-button" disabled={submitting}
						>{submitting ? 'Creating…' : 'Create corkboard'}</button
					>
					<button
						type="button"
						class="secondary-button"
						disabled={submitting}
						onclick={() => {
							creating = false;
							form = null;
						}}>Cancel</button
					>
				</div>
				{#if form?.message}<p id="create-error" class="creation-error" role="alert">
						{form.message}
					</p>{/if}
			</form>
		{/if}

		<section class="collection" aria-labelledby="collection-title">
			<div class="collection-heading">
				<div class="collection-title">
					<h2 id="collection-title">All corkboards</h2>
					<span class="paper-count">{boards.length}</span>
				</div>
				<span class="collection-note"
					>{data.notebookAccess.canEdit
						? 'Open a board to pick up where you left off.'
						: 'Explore the notes and connections on each board.'}</span
				>
			</div>
			{#if data.boardError}
				<div class="collection-error" role="alert">
					<p>{data.boardError}</p>
					<a class="secondary-button" href={resolve('/corkboard')} data-sveltekit-reload
						>Reload corkboards</a
					>
				</div>
			{:else}
				<div class="dashboard-filters">
					<div class="search-wrap dashboard-search">
						<Icon name="search" size={16} /><label class="visually-hidden" for="board-search"
							>Search corkboards</label
						><input
							id="board-search"
							type="search"
							bind:value={query}
							placeholder="Find a corkboard by name…"
						/>
					</div>
					<div class="filter-select sort-select">
						<label for="board-sort">Sort by</label><select id="board-sort" bind:value={sort}
							><option value="updated">Recently updated</option><option value="name"
								>Name A–Z</option
							></select
						>
					</div>
				</div>
				<div class="paper-grid">
					{#each filtered as board (board.id)}
						<a
							class="paper-card corkboard-card"
							href={resolve('/corkboard/[id]', { id: board.id })}
							aria-label={`${data.notebookAccess.canEdit ? 'Edit' : 'View'} ${board.name}`}
						>
							<h3 class="card-title">{board.name}</h3>
							<p class="board-card-details">
								{board.cardCount}
								{board.cardCount === 1 ? 'card' : 'cards'}<span
									class="count-separator"
									aria-hidden="true">·</span
								>{board.threadCount}
								{board.threadCount === 1 ? 'connection' : 'connections'}
							</p>
							<div class="card-footer">
								<span
									>{board.updatedAt
										? `Updated ${dateLabel(board.updatedAt)}`
										: 'Saved in this browser'}</span
								><span class="open-board"
									>{data.notebookAccess.canEdit ? 'Edit board' : 'View board'}<Icon
										name="external"
										size={14}
									/></span
								>
							</div>
						</a>
					{/each}
				</div>
				{#if !boards.length}
					<div class="empty-library">
						<div class="empty-board-mark"><Icon name="board" size={36} /></div>
						<h3>Give your ideas a board.</h3>
						<p>
							{data.notebookAccess.canEdit
								? 'Create a corkboard, give it a name, and bring your papers, notes, and images together.'
								: 'Corkboards will appear here when they are added.'}
						</p>
						{#if data.notebookAccess.canEdit}<button
								class="primary-button"
								disabled={!ready}
								onclick={startCreating}
								><Icon name="plus" size={16} />Create your first corkboard</button
							>{/if}
					</div>
				{:else if !filtered.length}
					<div class="no-results" role="status">
						<h3>No corkboards match your search.</h3>
						<p>
							Try another name, or <button
								class="text-button"
								onclick={() => {
									query = '';
								}}>clear your search</button
							>.
						</p>
					</div>
				{/if}
			{/if}
		</section>
		<footer class="dashboard-footer">
			<span
				>{data.notebookAccess.canEdit
					? 'Your ideas, gathered in one place.'
					: 'Public corkboards · Read only'}</span
			><a href={resolve('/')}>Back to papers</a>
		</footer>
	</div>
</div>

<style>
	.corkboard-library {
		min-height: 100%;
		color-scheme: light;
		--muted: #637084;
	}
	.corkboard-library .dashboard-heading {
		padding-top: 8px;
	}
	.corkboard-library .dashboard-heading p,
	.corkboard-library .collection-note,
	.corkboard-library .empty-library p {
		color: var(--muted);
	}
	.corkboard-library .dashboard-heading h1 {
		margin-top: 0;
	}
	.corkboard-library .new-corkboard {
		display: flex;
		flex-wrap: wrap;
		align-items: end;
		gap: 16px;
		padding: 24px;
		margin-bottom: 32px;
		border: 1px solid var(--line);
		border-radius: 6px;
		background: var(--paper);
	}
	.name-field {
		flex: 1 1 260px;
		min-width: 0;
	}
	.name-field label {
		display: block;
		font-size: 13px;
		font-weight: 600;
		margin-bottom: 8px;
	}
	.name-field input {
		width: 100%;
		min-height: 42px;
		padding: 9px 12px;
		border: 1px solid var(--line);
		border-radius: 5px;
		background: var(--paper);
	}
	.create-actions {
		display: flex;
		flex-wrap: wrap;
		gap: 10px;
	}
	.creation-error {
		flex-basis: 100%;
		margin: 0;
		color: var(--danger);
	}
	.collection-error {
		padding: 28px 0;
	}
	.collection-error p {
		margin-bottom: 16px;
	}
	.corkboard-library .corkboard-card {
		min-height: 224px;
	}
	.board-card-details {
		margin: 0 0 24px;
		color: var(--muted);
		font-size: 13px;
	}
	.count-separator {
		margin-inline: 0.3em;
	}
	.corkboard-library .card-title {
		font-size: 19px;
	}
	.corkboard-library .card-footer {
		color: var(--muted);
		font-size: 12px;
	}
	.corkboard-library .card-footer .open-board {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		color: var(--blue);
		white-space: nowrap;
	}
	.corkboard-library .empty-library {
		padding-top: 52px;
	}
	.empty-board-mark {
		display: flex;
		justify-content: center;
		color: var(--muted);
		margin-bottom: 16px;
	}
	.corkboard-library .dashboard-footer {
		color: var(--muted);
		font-size: 12px;
	}
	.corkboard-library .dashboard-footer a:hover {
		color: var(--blue);
	}
	.corkboard-library .filter-select label,
	.corkboard-library .filter-select select {
		color: var(--muted);
		font-size: 12px;
	}
	.corkboard-library input::placeholder {
		color: var(--muted);
	}
	.corkboard-library input {
		caret-color: var(--blue);
	}
	.corkboard-library ::selection {
		background: #dbe7ff;
		color: var(--ink);
	}
	@media (max-width: 600px) {
		.corkboard-library .new-corkboard {
			padding: 18px;
		}
		.corkboard-library .card-footer {
			flex-wrap: wrap;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.corkboard-library .paper-card {
			transition: none;
			transform: none;
		}
	}
</style>
