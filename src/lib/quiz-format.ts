import type { Difficulty } from './types/quiz';

export const SHORT_ANSWER_COUNT = 10;

/** App requirements also apply when an older saved prompt is in use. */
export const QUIZ_REQUIREMENTS = `Required quiz format (takes precedence over conflicting topic notes or older prompt instructions):
- Exactly 10 distinct short-answer questions, each answered in one short paragraph (about 3–5 sentences).
- No multiple-choice questions, separate coding section, code-writing exercises, or debugging challenges.
- Keep the requested topic mix. Do not force a C++ question when C++ is not among the selected topics.
- For C++ only, always use beginner fundamentals, regardless of the selected difficulty: stack vs heap, object lifetime and scope, pointers vs references, value vs reference passing, const, constructors/destructors, basic resource ownership, compilation vs runtime, and simple time/space complexity.
- Replace advanced C++ facets with those fundamentals. Avoid template metaprogramming, advanced concurrency, memory-ordering puzzles, and language-lawyer edge cases.
- C++ answers must be explainable in plain language without writing code. Other topics retain the requested difficulty.`;

export function isCppTopic(name: string): boolean {
	return /c\+\+|\bcpp\b|c plus plus/i.test(name);
}

export interface ChatTopicCategory {
	name: string;
	share: number;
	topics: { name: string; weight: number }[];
}

/** Preparing this text is entirely local; generation happens after pasting into ChatGPT. */
export function buildChatGptPrompt(
	bank: ChatTopicCategory[],
	difficulty: Difficulty,
	count: number
): string {
	const topics = bank.map((category) => {
		const names = isCppTopic(category.name)
			? 'C++ fundamentals only'
			: category.topics
					.map(
						(topic) =>
							`${isCppTopic(topic.name) ? 'C++ fundamentals' : topic.name} (weight ${topic.weight})`
					)
					.join(', ');
		return `- ${category.name} (${Math.round(category.share * 100)}% of the mix): ${names}`;
	});
	return `Be my daily learning tutor. Create today's quiz in this chat.
${QUIZ_REQUIREMENTS}

Choose ${count} topics from this bank, following the category shares and relative topic weights as closely as possible. Vary the choices across days and avoid repeating recent questions in this chat.
${topics.join('\n')}
Difficulty for topics other than C++: ${difficulty}.

Present the 10 numbered questions without answers. Let me respond in this chat, one at a time or all together. After I answer, explain any gaps and show a concise ideal answer for each attempted question. Do not reveal answers to questions I have not attempted unless I ask. Use only the topic list here and context I explicitly provide; this prompt does not give you access to my local files or website.`;
}
