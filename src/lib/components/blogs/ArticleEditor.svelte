<script lang="ts">
	import { onMount, tick, untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import type { Note } from '$lib/types/quiz';
	import { serializeBlogContent } from '$lib/blogs/model';
	import { readingMinutes } from '$lib/blogs/render';
	import { createTextareaHistory } from '$lib/labbook/textarea-history';
	import { resizedImageMarkdown, type ImageResize } from '$lib/labbook/image-resize';
	import { arrangeBlogImage, blogBlocks, type ImageLayoutAction } from '$lib/blogs/image-layout';
	import {
		continueList,
		insertText,
		readAttachment,
		storeAttachment,
		renderMath,
		loadKatex,
		templates
	} from '$lib/labbook/editor';
	import { ManualSave, type ManualStatus } from '$lib/manual-save';
	import { mergeManualBlog, sameBlog, saveManualBlog, validateSnapshot } from '$lib/blogs/manual';
	import { snapshotFromNote, type BlogSnapshot } from '$lib/blogs/sync-model';
	import { mapSelection } from '$lib/blogs/selection';
	import ArticleBody from './ArticleBody.svelte';

	let { note }: { note: Note } = $props();
	const id = untrack(() => note.id);
	const initial = untrack(() => snapshotFromNote(note));
	let title = $state(untrack(() => note.title));
	let category = $state(untrack(() => note.category || 'General'));
	let pinned = $state(untrack(() => note.pinned));
	let document = $state(
		untrack(() => ({ ...initial.document, attachments: { ...initial.document.attachments } }))
	);
	const markdownHistory = untrack(() => createTextareaHistory(document.markdown));
	let baseUpdatedAt = $state(untrack(() => note.updated_at));
	let mode = $state<'write' | 'split' | 'read'>('split');
	let selectedImage = $state<number | null>(null);
	let status = $state<ManualStatus>('saved');
	let message = $state('');
	let ready = $state(false);
	let uploading = $state(false);
	let textarea: HTMLTextAreaElement | undefined;
	let imageInput: HTMLInputElement;
	let equationDialog: HTMLDialogElement;
	let equation = $state('x = y');
	let blockEquation = $state(true);
	let mathReady = $state(false);
	let selection = { start: 0, end: 0 };
	let client: ManualSave<BlogSnapshot> | undefined;
	let destroyed = false;
	const minutes = $derived(readingMinutes(document.markdown));
	const equationPreview = $derived.by(() => {
		void mathReady;
		return renderMath(equation, blockEquation);
	});
	function currentSnapshot(): BlogSnapshot {
		return {
			id,
			title,
			category,
			pinned,
			updated_at: baseUpdatedAt,
			document: { ...document, attachments: { ...document.attachments } }
		};
	}
	function applyRemote(value: BlogSnapshot) {
		const before = document.markdown,
			after = value.document.markdown;
		const start = textarea?.selectionStart ?? selection.start,
			end = textarea?.selectionEnd ?? selection.end;
		const top = textarea?.scrollTop ?? 0;
		if (before !== after) {
			const mapped = mapSelection(before, after, start, end);
			selection = mapped;
			// Remote edits must not become local undo steps that erase another view's writing.
			markdownHistory.reset(after, mapped.start, mapped.end);
			void tick().then(() => {
				if (textarea) {
					textarea.setSelectionRange(mapped.start, mapped.end);
					textarea.scrollTop = top;
				}
			});
		}
		baseUpdatedAt = value.updated_at;
		title = value.title;
		category = value.category;
		pinned = value.pinned;
		document = { ...value.document, attachments: { ...value.document.attachments } };
	}
	function changed() {
		client?.changed();
	}
	async function flush(): Promise<boolean> {
		return (await client?.save()) ?? false;
	}
	function downloadDraft() {
		const url = URL.createObjectURL(
			new Blob(
				[
					JSON.stringify(
						{
							...note,
							title,
							category,
							pinned,
							content: serializeBlogContent(currentSnapshot().document)
						},
						null,
						2
					)
				],
				{ type: 'application/json' }
			)
		);
		const link = window.document.createElement('a');
		link.href = url;
		link.download = `labbook-post-${id}.json`;
		link.click();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	}
	async function deletePost() {
		if (!window.confirm('Delete this post and its images?')) return;
		await client?.cache();
		try {
			const response = await fetch(`/api/notes/${encodeURIComponent(id)}`, { method: 'DELETE' });
			if (!response.ok) throw new Error('The post could not be deleted.');
			await goto(resolve('/blogs'), { invalidateAll: true });
		} catch {
			message = 'The post could not be deleted. Your writing is still here.';
		}
	}
	function rememberSelection() {
		if (textarea) selection = { start: textarea.selectionStart, end: textarea.selectionEnd };
	}
	function resizeImage(resize: ImageResize) {
		if (mode !== 'split' || !ready) return;
		const next = resizedImageMarkdown(document.markdown, resize);
		if (next === document.markdown) return;
		markdownHistory.record(next, selection.start, selection.end);
		document.markdown = next;
		changed();
	}
	function arrangeImage(action: ImageLayoutAction, source: string) {
		if (mode !== 'split' || !ready || source !== document.markdown) return;
		const next = arrangeBlogImage(source, blogBlocks(source, document.attachments), action);
		if (!next) return;
		const restoreFocus =
			window.document.activeElement?.classList.contains('blog-image-move-handle');
		markdownHistory.record(next.markdown, selection.start, selection.end);
		document.markdown = next.markdown;
		selectedImage = next.selected;
		changed();
		if (restoreFocus)
			void tick().then(() => {
				if (window.document.activeElement === window.document.body) {
					window.document
						.querySelector<HTMLButtonElement>(
							`figure[data-figure-start="${next.selected}"] .blog-image-move-handle`
						)
						?.focus({ preventScroll: true });
				}
			});
	}
	function previewKeydown(event: KeyboardEvent) {
		if (
			event.defaultPrevented ||
			event.isComposing ||
			!textarea ||
			!(event.ctrlKey || event.metaKey) ||
			!['z', 'y'].includes(event.key.toLowerCase()) ||
			!(event.target instanceof Element) ||
			!event.target.closest('.blog-preview-pane')
		)
			return;
		event.preventDefault();
		textarea.dispatchEvent(
			new KeyboardEvent('keydown', {
				key: event.key,
				ctrlKey: event.ctrlKey,
				metaKey: event.metaKey,
				shiftKey: event.shiftKey,
				bubbles: true,
				cancelable: true
			})
		);
		event.target.closest<HTMLElement>('.blog-preview-pane')?.focus({ preventScroll: true });
	}
	async function insert(text: string, selectedLength?: number) {
		if (mode === 'read') {
			mode = 'write';
			await tick();
		}
		if (!textarea) return;
		textarea.setSelectionRange(selection.start, selection.end);
		insertText(
			textarea,
			text,
			selectedLength === undefined ? {} : { selectionStart: 0, selectionEnd: selectedLength }
		);
		rememberSelection();
	}
	function wrap(before: string, after = before, placeholder = 'text') {
		const selected = document.markdown.slice(selection.start, selection.end) || placeholder;
		void insert(`${before}${selected}${after}`);
	}
	function prefix(marker: string, placeholder: string) {
		const start = document.markdown.lastIndexOf('\n', selection.start - 1) + 1;
		const selected = document.markdown.slice(start, selection.end) || placeholder;
		selection.start = start;
		void insert(
			selected
				.split('\n')
				.map((line) => `${marker}${line}`)
				.join('\n')
		);
	}
	async function addImage(file?: File) {
		if (!file || uploading) return;
		if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
			message = 'Choose a PNG, JPEG, WebP, or GIF image.';
			return;
		}
		uploading = true;
		try {
			const attachment = await storeAttachment(await readAttachment(file));
			if (destroyed) return;
			const imageId = `image-${crypto.randomUUID()}`;
			const attachments = { ...document.attachments, [imageId]: attachment };
			serializeBlogContent({ ...document, attachments });
			document.attachments = attachments;
			const caption = file.name.replace(/\.[^.]+$/, '').replace(/[\[\]\n]/g, ' ');
			await insert(`\n\n![${caption}](attachment:${imageId})\n\n*Figure. Add a caption here.*\n\n`);
			await client?.cache();
		} catch (reason) {
			message = reason instanceof Error ? reason.message : 'The image could not be added.';
		} finally {
			uploading = false;
			if (imageInput) imageInput.value = '';
		}
	}
	function paste(event: ClipboardEvent) {
		const file = Array.from(event.clipboardData?.files || []).find((item) =>
			item.type.startsWith('image/')
		);
		if (file) {
			event.preventDefault();
			void addImage(file);
		}
	}
	function keydown(event: KeyboardEvent) {
		if (event.defaultPrevented || event.isComposing) return;
		if ((event.ctrlKey || event.metaKey) && ['b', 'i', 'k'].includes(event.key.toLowerCase())) {
			event.preventDefault();
			rememberSelection();
			if (event.key.toLowerCase() === 'b') wrap('**');
			else if (event.key.toLowerCase() === 'i') wrap('*');
			else wrap('[', '](https://)', 'link text');
		} else continueList(event);
	}
	function showEquation() {
		equationDialog.showModal();
	}
	function addEquation(event: SubmitEvent) {
		event.preventDefault();
		equationDialog.close();
		void insert(blockEquation ? `\n\n$$\n${equation}\n$$\n\n` : `$${equation}$`);
	}

	onMount(() => {
		client = new ManualSave({
			scope: `blog:${id}`,
			initial,
			getState: () => $state.snapshot(currentSnapshot()),
			onChange: applyRemote,
			onStatus: (value, text) => {
				status = value;
				message = text;
			},
			validate: validateSnapshot,
			equal: sameBlog,
			merge: mergeManualBlog,
			commit: saveManualBlog
		});
		void client.open().finally(() => {
			if (!destroyed) ready = true;
		});
		const preserve = () => {
			void client?.cache();
		};
		window.addEventListener('pagehide', preserve);
		window.document.addEventListener('visibilitychange', preserve);
		void loadKatex()
			.then(() => {
				if (!destroyed) mathReady = true;
			})
			.catch(() => {});
		return () => {
			preserve();
			destroyed = true;
			client?.stop();
			window.removeEventListener('pagehide', preserve);
			window.document.removeEventListener('visibilitychange', preserve);
		};
	});
</script>

<!-- eslint-disable svelte/no-at-html-tags -- The equation preview is generated only by KaTeX with trust:false or an HTML-escaping fallback. -->
<svelte:window onkeydown={previewKeydown} />
<svelte:head><title>Edit {title || 'Untitled post'} — Labbook</title></svelte:head>
<section class="blog-editor" aria-label="Post editor">
	<div class="blog-editor-topline">
		<a class="blog-back" href={resolve('/blogs')}>← All posts</a>
		<div class="blog-save-actions">
			<a
				class="blog-button"
				href={resolve(`/blogs/${encodeURIComponent(id)}` as '/blogs')}
				target="_blank"
				rel="noopener">Open reading view</a
			>
		</div>
	</div>
	<fieldset disabled={!ready} class="blog-editor-fields">
		<div class="blog-editor-heading">
			<label for="post-category">Category</label><input
				id="post-category"
				class="blog-category-input"
				value={category}
				oninput={(event) => {
					category = event.currentTarget.value;
					changed();
				}}
				placeholder="General"
				maxlength="100"
			/><button
				class="blog-pin-button"
				class:active={pinned}
				aria-pressed={pinned}
				onclick={() => {
					pinned = !pinned;
					changed();
				}}>{pinned ? 'Pinned' : 'Pin post'}</button
			>
		</div>
		<label class="blog-sr-only" for="post-title">Post title</label><input
			id="post-title"
			class="blog-title-input"
			value={title}
			oninput={(event) => {
				title = event.currentTarget.value;
				changed();
			}}
			placeholder="Untitled post"
			maxlength="1000"
		/>
		<label class="blog-sr-only" for="post-description">Short description</label><textarea
			id="post-description"
			class="blog-description-input"
			rows="2"
			value={document.description}
			oninput={(event) => {
				document.description = event.currentTarget.value;
				changed();
			}}
			placeholder="A short introduction to the idea…"
			maxlength="1000"></textarea>
		<div class="blog-author-row">
			<label for="post-author">By</label><input
				id="post-author"
				value={document.author}
				oninput={(event) => {
					document.author = event.currentTarget.value;
					changed();
				}}
				placeholder="Your name"
				maxlength="200"
			/><span>{minutes} min read</span>
		</div>
		<div class="blog-editor-bar">
			<div class="blog-mode-switch" aria-label="Editor view">
				{#each ['write', 'split', 'read'] as view (view)}<button
						class:active={mode === view}
						aria-pressed={mode === view}
						onclick={() => (mode = view as typeof mode)}
						>{view === 'write' ? 'Write' : view === 'split' ? 'Split' : 'Read'}</button
					>{/each}
			</div>
			<span class="blog-markdown-label">Markdown &amp; LaTeX</span>
		</div>
		{#if mode !== 'read'}<div class="blog-toolbar" aria-label="Formatting">
				<button title="Bold (Ctrl+B)" aria-label="Bold" onclick={() => wrap('**')}
					><strong>B</strong></button
				><button title="Italic (Ctrl+I)" aria-label="Italic" onclick={() => wrap('*')}
					><em>I</em></button
				><span class="blog-toolbar-divider"></span><button
					title="Heading"
					onclick={() => prefix('## ', 'Section heading')}>H2</button
				><button title="Subheading" onclick={() => prefix('### ', 'Subheading')}>H3</button><button
					title="Bullet list"
					aria-label="Bullet list"
					onclick={() => prefix('- ', 'An idea')}>• List</button
				><button
					title="Numbered list"
					aria-label="Numbered list"
					onclick={() => prefix('1. ', 'First step')}>1. List</button
				><button
					title="Block quote"
					aria-label="Block quote"
					onclick={() => prefix('> ', 'A thought worth keeping')}>“ Quote</button
				><button
					title="Code block"
					aria-label="Code block"
					onclick={() => wrap('```\n', '\n```', 'code')}>{'{ }'}</button
				><button title="Link (Ctrl+K)" onclick={() => wrap('[', '](https://)', 'link text')}
					>Link</button
				><span class="blog-toolbar-divider"></span><button
					title="Insert an equation"
					onclick={showEquation}>∑ Equation</button
				><button disabled={uploading} onclick={() => imageInput.click()}
					>{uploading ? 'Adding…' : '+ Image'}</button
				><button
					onclick={() =>
						void insert('\n\n## References\n\n1. [Author, title](https://example.com)\n')}
					>+ References</button
				>
			</div>{/if}
		<div class="blog-editing-panes" class:split={mode === 'split'}>
			{#if mode !== 'read'}<div class="blog-writing-pane">
					<label class="blog-sr-only" for="post-markdown">Post content</label><textarea
						id="post-markdown"
						{@attach (node) => {
							textarea = node;
							const detachHistory = untrack(() => markdownHistory.attach(node));
							return () => {
								detachHistory();
								textarea = undefined;
							};
						}}
						value={document.markdown}
						oninput={(event) => {
							document.markdown = event.currentTarget.value;
							selectedImage = null;
							changed();
						}}
						onselect={rememberSelection}
						onclick={rememberSelection}
						onkeyup={rememberSelection}
						onblur={rememberSelection}
						onkeydown={keydown}
						onpaste={paste}
						spellcheck="true"
						placeholder="Start with an idea. Use ## for sections, $…$ for inline math, and $$…$$ for equations."
					></textarea>
				</div>{/if}
			{#if mode !== 'write'}<div class="blog-preview-pane" tabindex="-1">
					<span class="blog-preview-label"
						>{mode === 'split' ? 'Live preview' : 'Reading preview'}</span
					><ArticleBody
						{document}
						showContents={mode === 'read'}
						onImageResize={mode === 'split' ? resizeImage : undefined}
						onImageLayout={mode === 'split' ? arrangeImage : undefined}
						onImageSelect={(start) => (selectedImage = start)}
						{selectedImage}
					/>
				</div>{/if}
		</div>
	</fieldset>
	<div class="blog-editor-footer">
		<div>
			<button class="blog-text-button" onclick={() => downloadDraft()}>Download a copy</button
			><button class="blog-text-button danger" onclick={deletePost} disabled={uploading || !ready}
				>Delete post</button
			>
		</div>
		{#if message}<span class="manual-save-message" role="status">{message}</span>{/if}
		<button
			class="blog-button primary"
			onclick={() => void flush()}
			disabled={!ready || uploading || status === 'saving'}
			>{status === 'saving' ? 'Saving...' : 'Save'}</button
		>
	</div>
	<input
		class="blog-hidden-input"
		type="file"
		{@attach (node) => {
			imageInput = node;
		}}
		accept="image/png,image/jpeg,image/webp,image/gif"
		onchange={() => void addImage(imageInput.files?.[0])}
		tabindex="-1"
		aria-label="Attach an image"
	/>
</section>

<dialog
	class="blog-equation-dialog blogs"
	{@attach (node) => {
		equationDialog = node;
	}}
>
	<form onsubmit={addEquation}>
		<div class="blog-dialog-heading">
			<div>
				<p class="blog-eyebrow">A little mathematical clarity</p>
				<h2>Insert an equation</h2>
			</div>
			<button
				type="button"
				class="blog-close"
				aria-label="Close equation dialog"
				onclick={() => equationDialog.close()}>×</button
			>
		</div>
		<label for="equation-source">LaTeX</label><textarea
			id="equation-source"
			bind:value={equation}
			rows="4"
			spellcheck="false"></textarea>
		<div class="blog-equation-templates">
			{#each Object.entries(templates) as [name, value] (name)}<button
					type="button"
					onclick={() => (equation = value.replace(/^\$\$\s*|\s*\$\$$/g, ''))}>{name}</button
				>{/each}
		</div>
		<label class="blog-checkbox"
			><input type="checkbox" bind:checked={blockEquation} />Display on its own line</label
		>
		<div class="blog-equation-preview" aria-label="Equation preview">{@html equationPreview}</div>
		<div class="blog-dialog-actions">
			<button type="button" class="blog-button" onclick={() => equationDialog.close()}
				>Cancel</button
			><button class="blog-button primary" type="submit" disabled={!equation.trim()}
				>Insert equation</button
			>
		</div>
	</form>
</dialog>
