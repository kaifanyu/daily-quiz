<script lang="ts">
	import '../app.css';
	import { page } from '$app/state';
	import favicon from '$lib/assets/favicon.svg';
	import Nav from '$lib/components/Nav.svelte';
	import SiteNav from '$lib/components/SiteNav.svelte';
	import type { LayoutProps } from './$types';

	let { children, data }: LayoutProps = $props();
	let notebook = $derived(page.url.pathname === '/' || page.url.pathname === '/corkboard');
	let corkboard = $derived(page.url.pathname.startsWith('/corkboard/'));
	let blog = $derived(page.url.pathname === '/blogs' || page.url.pathname.startsWith('/blogs/'));
	let quiz = $derived(
		['/daily-quiz', '/quiz', '/history', '/sources', '/topics', '/prompts'].some(
			(path) => page.url.pathname === path || page.url.pathname.startsWith(`${path}/`)
		)
	);
</script>

<svelte:head>
	<link rel="icon" href={favicon} />
	<title>Labbook</title>
</svelte:head>

<div
	class={[
		'site-shell',
		{ 'notebook-shell': notebook, 'corkboard-shell': corkboard, 'blog-shell': blog }
	]}
	data-sveltekit-preload-data={notebook || blog ? 'off' : undefined}
>
	<SiteNav access={data.notebookAccess} />
	{#if quiz}<Nav />{/if}
	<main
		id="site-content"
		class={{ contained: !notebook && !corkboard, 'corkboard-main': corkboard }}
		tabindex="-1"
	>
		{@render children()}
	</main>
</div>

<style>
	.site-shell {
		min-height: 100vh;
		background: var(--background);
		font-family:
			'Segoe UI',
			-apple-system,
			BlinkMacSystemFont,
			sans-serif;
		--primary: #2862da;
		--primary-hover: #1d4eb7;
		--ring: #2862da;
	}
	.notebook-shell {
		background: #f5f7f9;
		--background: #f5f7f9;
		--surface: #fff;
		--surface-2: #f1f5f9;
		--border: #e2e7ee;
		--foreground: #304258;
		--muted: #7d8999;
		--primary-foreground: #fff;
	}
	.corkboard-shell {
		display: flex;
		flex-direction: column;
		height: 100dvh;
		min-height: 0;
		overflow: hidden;
	}
	.corkboard-shell :global(.site-header) {
		flex-shrink: 0;
	}
	.corkboard-main {
		flex: 1;
		min-height: 0;
	}
	.contained {
		max-width: 1152px;
		margin: 0 auto;
		padding: 32px 24px;
	}
	.blog-shell {
		background: #fff;
		--background: #fff;
		--surface: #fff;
		--surface-2: #f6f8fb;
		--border: #e3e8ef;
		--foreground: #29394d;
		--muted: #748092;
		--primary-foreground: #fff;
	}
	:global(.dark) .site-shell:not(.notebook-shell):not(.blog-shell) {
		--primary: #8aafff;
		--primary-hover: #b3caff;
		--ring: #8aafff;
		--primary-foreground: #102242;
	}
	@media (max-width: 640px) {
		.contained {
			padding: 24px 16px;
		}
	}
</style>
