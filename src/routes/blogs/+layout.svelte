<script lang="ts">
	import type { Snippet } from 'svelte';
	import '$lib/components/blogs/blogs.css';
	let { children }: { children: Snippet } = $props();
</script>

<div class="blogs">{@render children()}</div>
