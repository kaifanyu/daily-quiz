<script lang="ts">
	import { onMount, tick } from 'svelte';
	import {
		continueList,
		insertText,
		readAttachment,
		storeAttachment,
		templates
	} from '$lib/labbook/editor';
	import {
		COLORS,
		MAX_CARD_TEXT,
		MAX_WRITING_IMAGES,
		type BoardCard,
		type WritingChange
	} from './board';
	import Icon from './Icon.svelte';
	import MarkdownContent from './MarkdownContent.svelte';

	type WritingImageMime = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';

	let {
		card,
		mathReady,
		onupdate,
		ondone,
		onmove,
		onmovekey
	}: {
		card: BoardCard;
		mathReady: boolean;
		onupdate: (change: WritingChange) => void;
		ondone: () => void;
		onmove: (event: PointerEvent) => void;
		onmovekey: (event: KeyboardEvent) => void;
	} = $props();

	let view = $state<'write' | 'split' | 'read'>('write');
	let message = $state('');
	let busy = $state(false);
	let editor: HTMLTextAreaElement;
	let imageInput: HTMLInputElement;
	let active = true;
	let imageTarget: { source: string; start: number; end: number } | undefined;
	const helpId = $props.id();

	onMount(() => {
		editor.focus({ preventScroll: true });
		return () => {
			active = false;
		};
	});

	async function changeView(next: typeof view) {
		view = next;
		if (next !== 'read') {
			await tick();
			editor?.focus({ preventScroll: true });
		}
	}
	function input() {
		// Toolbar and list insertions use setRangeText, which bypasses native maxlength.
		if (editor.value.length > MAX_CARD_TEXT) {
			const cursor = Math.min(editor.selectionStart, card.text.length);
			editor.value = card.text;
			editor.setSelectionRange(cursor, cursor);
			message = 'This card is full (20,000 characters). Continue on another card.';
			return;
		} else message = '';
		onupdate({ text: editor.value });
	}
	async function insert(text: string, selectStart?: number, selectEnd?: number) {
		if (view === 'read') await changeView('write');
		if (
			editor.value.length - (editor.selectionEnd - editor.selectionStart) + text.length >
			MAX_CARD_TEXT
		) {
			message = 'This card is full (20,000 characters). Remove some text before inserting more.';
			return;
		}
		insertText(editor, text, { selectionStart: selectStart, selectionEnd: selectEnd });
	}
	async function wrap(marker: string, fallback: string) {
		if (view === 'read') await changeView('write');
		const text = editor.value.slice(editor.selectionStart, editor.selectionEnd) || fallback;
		await insert(`${marker}${text}${marker}`, marker.length, marker.length + text.length);
	}
	function noteKey(event: KeyboardEvent) {
		continueList(event);
		if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'b') {
			event.preventDefault();
			void wrap('**', 'bold text');
		}
	}
	function rememberImageTarget() {
		imageTarget = { source: card.text, start: editor.selectionStart, end: editor.selectionEnd };
	}
	async function addImage(file?: File) {
		if (!file || busy) return;
		const destination = imageTarget;
		if (!destination) return;
		busy = true;
		try {
			if (!file.type.startsWith('image/'))
				throw new Error('Choose a PNG, JPEG, WebP, or GIF image.');
			if (Object.keys(card.attachments ?? {}).length >= MAX_WRITING_IMAGES)
				throw new Error('This card has 20 images. Use another card for more.');
			const embedded = await readAttachment(file);
			if (!active) return;
			if (embedded.mime === 'application/pdf' || (embedded.data?.length ?? 0) > 6_000_000)
				throw new Error('That image is too large. Try a smaller image.');
			const attachment = await storeAttachment(embedded);
			if (!active) return;
			const id = crypto.randomUUID();
			const name = attachment.name.slice(0, 200);
			const markdown = `\n\n![${name.replace(/[\[\]\r\n]/g, ' ')}](attachment:${id})\n\n`;
			const start = card.text === destination.source ? destination.start : card.text.length;
			const end = card.text === destination.source ? destination.end : card.text.length;
			const text = card.text.slice(0, start) + markdown + card.text.slice(end);
			if (text.length > MAX_CARD_TEXT)
				throw new Error('This card is full. Remove some text before adding an image.');
			onupdate({
				text,
				attachments: {
					...card.attachments,
					[id]: attachment.url
						? { name, mime: embedded.mime as WritingImageMime, url: attachment.url }
						: { name, mime: embedded.mime as WritingImageMime, data: embedded.data ?? '' }
				}
			});
			message = '';
			await changeView('split');
			editor.setSelectionRange(start + markdown.length, start + markdown.length);
		} catch (error) {
			if (active)
				message = error instanceof Error ? error.message : 'That image could not be inserted.';
		} finally {
			busy = false;
			if (imageInput) imageInput.value = '';
		}
	}
	function paste(event: ClipboardEvent) {
		const file = [...(event.clipboardData?.items ?? [])]
			.find((item) => item.type.startsWith('image/'))
			?.getAsFile();
		if (!file) return;
		event.preventDefault();
		rememberImageTarget();
		void addImage(file);
	}
</script>

<section class="card-writing" data-chrome aria-label="Write on card">
	<div class="writing-heading">
		<button
			class="writing-move"
			aria-label="Move writing card"
			title="Drag to move this card"
			onpointerdown={onmove}
			onkeydown={onmovekey}
		>
			<Icon name="move" size={16} />
		</button>
		<div class="writing-views" role="group" aria-label="Writing view">
			{#each ['write', 'split', 'read'] as mode (mode)}
				<button aria-pressed={view === mode} onclick={() => changeView(mode as typeof view)}
					>{mode === 'write' ? 'Write' : mode === 'split' ? 'Split' : 'Read'}</button
				>
			{/each}
		</div>
		<button class="writing-done" onclick={ondone} title="Finish writing (Esc)">Done</button>
	</div>
	<input
		class="writing-title"
		aria-label="Title"
		value={card.title}
		maxlength="200"
		placeholder="Title (optional)"
		oninput={(event) => onupdate({ title: event.currentTarget.value })}
	/>
	{#if view !== 'read'}
		<div class="writing-tools" role="group" aria-label="Text formatting">
			<button title="Bold (Ctrl+B)" aria-label="Bold" onclick={() => wrap('**', 'bold text')}
				><strong>B</strong></button
			>
			<button title="Inline code" aria-label="Inline code" onclick={() => wrap('`', 'code')}
				><Icon name="code" size={16} /></button
			>
			<select
				aria-label="Insert equation"
				value=""
				onchange={(event) => {
					const template = event.currentTarget.value as keyof typeof templates;
					if (template in templates) void insert(`\n\n${templates[template]}\n\n`);
					event.currentTarget.value = '';
				}}
			>
				<option value="" disabled>Equation</option>
				<option value="equation">Equation</option>
				<option value="fraction">Fraction</option>
				<option value="sum">Sum</option>
				<option value="matrix">Matrix</option>
				<option value="loss">Loss function</option>
			</select>
			<button
				title="Insert image"
				aria-label="Insert image"
				disabled={busy}
				onclick={() => {
					rememberImageTarget();
					imageInput.click();
				}}><Icon name="image" size={16} /></button
			>
			<select
				class="writing-color"
				title="Paper color"
				aria-label="Paper color"
				value={card.color}
				onchange={(event) => onupdate({ color: event.currentTarget.value as BoardCard['color'] })}
			>
				{#each COLORS as color (color)}<option value={color}>{color}</option>{/each}
			</select>
		</div>
	{/if}
	<div class="writing-content" data-view={view}>
		<textarea
			{@attach (node) => {
				editor = node;
			}}
			aria-label="Notes"
			aria-describedby={helpId}
			value={card.text}
			maxlength={MAX_CARD_TEXT}
			hidden={view === 'read'}
			oninput={input}
			onkeydown={noteKey}
			onpaste={paste}
			spellcheck="true"></textarea>
		{#if view !== 'write'}
			<!-- svelte-ignore a11y_no_noninteractive_tabindex (The scrollable preview needs keyboard access.) -->
			<div class="writing-preview" role="region" aria-label="Writing preview" tabindex="0">
				<MarkdownContent source={card.text} attachments={card.attachments} {mathReady} />
			</div>
		{/if}
	</div>
	<p class="sr-only" id={helpId}>
		Markdown and LaTeX supported. Use $…$ for inline math or $$…$$ for display equations.
	</p>
	{#if message}<p class="writing-message" role="status">{message}</p>{/if}
	{#if busy}<p class="writing-message" role="status">Adding image…</p>{/if}
	<input
		class="sr-only"
		type="file"
		{@attach (node) => {
			imageInput = node;
		}}
		aria-label="Insert writing image"
		accept="image/png,image/jpeg,image/webp,image/gif"
		tabindex="-1"
		onchange={(event) => addImage(event.currentTarget.files?.[0])}
	/>
</section>
