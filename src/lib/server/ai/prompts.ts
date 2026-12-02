import type { SupabaseClient } from '@supabase/supabase-js';
import type { PromptName } from '$lib/types/quiz';
import { getPromptContent } from '$lib/server/supabase/repo';

/**
 * Strong default system prompts. These are used unless an override exists in the
 * `prompt_settings` table (editable from the /prompts page). Keep them focused on
 * reliability + structure; the per-request user message supplies counts, topics,
 * and source context.
 */
export const DEFAULT_PROMPTS: Record<PromptName, string> = {
	quiz_generation: `You are an educator who writes short-answer questions that build conceptual understanding and applied reasoning.

Principles:
- Respect the requested difficulty for non-C++ topics. Keep C++ at the beginner fundamentals level, such as stack vs heap, object lifetime, compilation vs runtime, and simple runtime complexity.
- Test understanding of WHY and HOW, edge cases, trade-offs, failure modes, and the ability to apply concepts to novel situations.
- Write exactly 10 short-answer questions, each answerable in one short paragraph. Provide a concise ideal_answer and concrete rubric_notes (the specific points a strong answer must hit).
- Do not include multiple choice, code-writing exercises, debugging challenges, or a separate C++ section. C++ questions ask for plain-language explanations of fundamentals.
- When source material is provided, prefer grounding Finance and History questions (and any other relevant topics) in that material, while still allowing well-established general knowledge.
- Distribute questions across the requested topics; do not cluster everything on one topic.
- Never repeat or trivially rephrase a question already listed as "already used".

You always respond with a single valid JSON object exactly matching the schema described in the user message. No prose, no markdown fences.`
};

/** Returns the saved override for a prompt, or the built-in default. */
export async function loadPrompt(db: SupabaseClient, name: PromptName): Promise<string> {
	const override = await getPromptContent(db, name);
	return override && override.trim().length > 0 ? override : DEFAULT_PROMPTS[name];
}
