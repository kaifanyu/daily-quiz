<script lang="ts">
	import { resolve } from '$app/paths';
	import type { PageData } from './$types';
	import Badge from '$lib/components/Badge.svelte';
	import Button from '$lib/components/Button.svelte';
	import McqResultCard from '$lib/components/results/McqResultCard.svelte';
	import ShortAnswerResultCard from '$lib/components/results/ShortAnswerResultCard.svelte';
	import { formatDate, pct } from '$lib/format';

	let { data }: { data: PageData } = $props();
	const quiz = $derived(data.quiz);
	const evaluation = $derived(data.evaluation);

	const mcqById = $derived(new Map(quiz.mcq_questions.map((q) => [q.id, q])));
	const saById = $derived(new Map(quiz.short_answer_questions.map((q) => [q.id, q])));
	const accuracy = $derived(
		evaluation.mcq_total > 0 ? evaluation.mcq_correct / evaluation.mcq_total : null
	);
</script>

<div class="mb-6">
	<a href={resolve('/daily-quiz')} class="text-sm font-medium text-primary hover:underline"
		>← Dashboard</a
	>
	<h1 class="mt-2 text-2xl font-bold tracking-tight text-foreground sm:text-3xl">{quiz.title}</h1>
	<p class="mt-1 text-sm text-muted">Completed {formatDate(data.submission.created_at)}</p>
	<div class="mt-3 flex flex-wrap items-center gap-2">
		<Badge tone="primary" class="capitalize">{quiz.difficulty}</Badge>
		{#if evaluation.mcq_total > 0}
			<Badge tone="neutral"
				>MCQ {evaluation.mcq_correct}/{evaluation.mcq_total} · {pct(accuracy)}</Badge
			>
		{/if}
	</div>
</div>

<!-- Short answers — your response alongside the model's ideal answer -->
<section class="mb-10">
	<h2 class="mb-4 text-lg font-semibold text-foreground">Short answers</h2>
	<div class="space-y-4">
		{#each evaluation.short_answer_results as result, i (result.question_id)}
			{@const q = saById.get(result.question_id)}
			{#if q}
				<ShortAnswerResultCard question={q} {result} index={i + 1} />
			{/if}
		{/each}
	</div>
</section>

<!-- Multiple choice review -->
{#if evaluation.mcq_results.length > 0}
	<section class="mb-10">
		<h2 class="mb-4 text-lg font-semibold text-foreground">Multiple-choice review</h2>
		<div class="space-y-4">
			{#each evaluation.mcq_results as result, i (result.question_id)}
				{@const q = mcqById.get(result.question_id)}
				{#if q}
					<McqResultCard question={q} {result} index={i + 1} />
				{/if}
			{/each}
		</div>
	</section>
{/if}

<div class="flex flex-wrap gap-3">
	<Button href="/quiz/new" size="lg">Generate another quiz</Button>
	<Button href="/history" variant="secondary">View history</Button>
</div>
