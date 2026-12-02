import type OpenAI from 'openai';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Difficulty, Quiz, SelectedTopic } from '$lib/types/quiz';
import { isCppTopic, QUIZ_REQUIREMENTS, SHORT_ANSWER_COUNT } from '$lib/quiz-format';
import { chatJSON } from './openai';
import { aiShortAnswerBatchSchema } from './schemas';
import { loadPrompt } from './prompts';
import { buildSourceContext } from './context';
import { getContextSources } from '$lib/server/supabase/repo';

export interface GenerateDeps {
	client: OpenAI;
	model: string;
	db: SupabaseClient;
}

export interface GenerateOptions {
	topics: string[];
	difficulty: Difficulty;
	topicDetails?: SelectedTopic[];
}

function renderTopics(topics: string[], details?: SelectedTopic[]): string {
	if (!details?.length) {
		return topics.map((topic) => (isCppTopic(topic) ? 'C++ fundamentals' : topic)).join(', ');
	}
	return details
		.map((topic) => {
			if (isCppTopic(`${topic.name} ${topic.category}`)) return '- C++ fundamentals';
			const bits: string[] = [];
			if (topic.subtopics?.length) bits.push(`focus facets: ${topic.subtopics.join(', ')}`);
			if (topic.angle) bits.push(`angle: ${topic.angle}`);
			if (topic.keep_getting_wrong?.length)
				bits.push(`reinforce: ${topic.keep_getting_wrong.join(', ')}`);
			if (topic.personal_note) bits.push(`context: ${topic.personal_note}`);
			return `- ${topic.name} [${topic.category}]${bits.length ? ` — ${bits.join('; ')}` : ''}`;
		})
		.join('\n');
}

export interface GenerateResult {
	quiz: Quiz;
	sourceContextSummary: string | null;
}

/** Generate one validated batch of paragraph-answer questions. */
export async function generateQuiz(
	deps: GenerateDeps,
	options: GenerateOptions
): Promise<GenerateResult> {
	const [quizSystem, sources] = await Promise.all([
		loadPrompt(deps.db, 'quiz_generation'),
		getContextSources(deps.db)
	]);
	const { contextText, contextSummary } = buildSourceContext(sources);
	const result = await chatJSON(deps.client, {
		model: deps.model,
		schema: aiShortAnswerBatchSchema,
		// Saved prompts may still request MCQs or advanced coding; app rules win.
		system: `${quizSystem}\n\n${QUIZ_REQUIREMENTS}`,
		temperature: 0.8,
		maxTokens: 6000,
		label: 'short-answer generation',
		user: `Generate exactly ${SHORT_ANSWER_COUNT} short-answer questions, each answerable in one short paragraph.
Topics to draw from (distribute across the requested mix):
${renderTopics(options.topics, options.topicDetails)}
Difficulty for topics other than C++: ${options.difficulty}. C++ is always beginner fundamentals.
${contextText ? `\nSource material to ground relevant questions:\n${contextText}\n` : ''}
Return a single JSON object of exactly this shape:
{
  "questions": [
    {
      "question": "string",
      "ideal_answer": "string (a concise model paragraph)",
      "rubric_notes": ["string (specific points a strong answer must hit)"],
      "topic_tags": ["string"],
      "is_coding_question": false
    }
  ]
}`
	});

	const now = new Date();
	const quiz: Quiz = {
		id: crypto.randomUUID(),
		created_at: now.toISOString(),
		title: `Daily Learning Quiz — ${now.toLocaleDateString('en-US', {
			timeZone: 'America/New_York',
			year: 'numeric',
			month: 'long',
			day: 'numeric'
		})}`,
		topics: [
			...new Set(
				options.topics.map((topic) => {
					const detail = options.topicDetails?.find((item) => item.name === topic);
					return isCppTopic(`${topic} ${detail?.category ?? ''}`) ? 'C++ fundamentals' : topic;
				})
			)
		],
		difficulty: options.difficulty,
		// Retain the storage shape so historical quizzes remain readable.
		mcq_questions: [],
		short_answer_questions: result.questions.map((question, index) => ({
			...question,
			id: `s${index + 1}`,
			is_coding_question: false
		}))
	};
	return { quiz, sourceContextSummary: contextSummary };
}
