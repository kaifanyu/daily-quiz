import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { extname } from 'node:path';
import test from 'node:test';

// Resolve the app's aliases for Node's native TypeScript runner.
const lib = new URL('../src/lib/', import.meta.url);
registerHooks({
	resolve(specifier, context, nextResolve) {
		if (specifier.startsWith('$lib/')) {
			return nextResolve(new URL(`${specifier.slice(5)}.ts`, lib).href, context);
		}
		if (
			specifier.startsWith('.') &&
			context.parentURL?.startsWith(lib.href) &&
			!extname(specifier)
		) {
			const candidate = new URL(`${specifier}.ts`, context.parentURL);
			if (existsSync(candidate)) return nextResolve(candidate.href, context);
		}
		return nextResolve(specifier, context);
	}
});

const { generateQuiz } = await import('../src/lib/server/ai/generate.ts');
const { evaluateSubmission } = await import('../src/lib/server/ai/evaluate.ts');
const { toPublicQuiz } = await import('../src/lib/quiz-public.ts');
const { buildChatGptPrompt } = await import('../src/lib/quiz-format.ts');

const questions = (count = 10) =>
	Array.from({ length: count }, (_, index) => ({
		question: `Explain fundamental concept ${index + 1} in a paragraph.`,
		ideal_answer: 'This stored model answer is withheld until submission.',
		rubric_notes: ['Explain the concept and give a simple example.'],
		topic_tags: ['Fundamentals'],
		is_coding_question: false
	}));

function harness(batches, prompt = 'An old prompt requesting 30 MCQs and coding challenges.') {
	const calls = [];
	return {
		calls,
		deps: {
			model: 'fixture-model',
			client: {
				chat: {
					completions: {
						async create(request) {
							calls.push(structuredClone(request));
							return {
								choices: [
									{ message: { content: JSON.stringify({ questions: batches[calls.length - 1] }) } }
								]
							};
						}
					}
				}
			},
			db: {
				from(table) {
					assert.ok(['prompt_settings', 'source_materials'].includes(table));
					return {
						select() {
							return this;
						},
						eq() {
							return this;
						},
						async maybeSingle() {
							return { data: { content: prompt }, error: null };
						},
						async order() {
							return { data: [], error: null };
						}
					};
				}
			}
		}
	};
}

const options = {
	topics: ['Template metaprogramming', 'Reinforcement learning'],
	difficulty: 'expert',
	topicDetails: [
		{
			name: 'Template metaprogramming',
			category: 'C++',
			subtopics: ['SFINAE'],
			angle: 'Advanced puzzles'
		},
		{ name: 'Reinforcement learning', category: 'AI', subtopics: ['Policy gradients'] }
	]
};

test('new quizzes use one batch, no MCQs or forced coding, and keep the non-C++ topic mix', async () => {
	const { deps, calls } = harness([questions()]);
	const { quiz } = await generateQuiz(deps, options);
	assert.equal(calls.length, 1);
	assert.deepEqual(quiz.mcq_questions, []);
	assert.equal(quiz.short_answer_questions.length, 10);
	assert.deepEqual(
		quiz.short_answer_questions.map((q) => q.id),
		Array.from({ length: 10 }, (_, i) => `s${i + 1}`)
	);
	assert.ok(quiz.short_answer_questions.every((q) => q.is_coding_question === false));
	assert.deepEqual(quiz.topics, ['C++ fundamentals', 'Reinforcement learning']);
	assert.match(calls[0].messages[0].content, /takes precedence/);
	assert.match(calls[0].messages[0].content, /stack vs heap/);
	assert.match(calls[0].messages[1].content, /Policy gradients/);
	assert.doesNotMatch(
		calls[0].messages[1].content,
		/SFINAE|Template metaprogramming|Advanced puzzles/
	);
	const publicQuiz = toPublicQuiz(quiz);
	assert.ok(
		publicQuiz.short_answer_questions.every((q) => !('ideal_answer' in q) && !('rubric_notes' in q))
	);
	const evaluation = evaluateSubmission(quiz, {}, { s1: 'My paragraph.' });
	assert.equal(evaluation.mcq_total, 0);
	assert.equal(evaluation.short_answer_results.length, 10);
	assert.equal(evaluation.short_answer_results[0].user_answer, 'My paragraph.');
});

for (const count of [0, 9, 11]) {
	test(`a ${count}-question response is repaired to exactly 10`, async () => {
		const { deps, calls } = harness([questions(count), questions()]);
		const { quiz } = await generateQuiz(deps, options);
		assert.equal(calls.length, 2);
		assert.equal(quiz.short_answer_questions.length, 10);
		assert.match(calls[1].messages.at(-1).content, /invalid/);
	});
}

test('coding exercises are rejected and persistent invalid output fails instead of saving a partial quiz', async () => {
	const coding = questions();
	coding[0].is_coding_question = true;
	const { deps, calls } = harness([coding, questions(9)]);
	await assert.rejects(generateQuiz(deps, options), /invalid JSON after one repair attempt/);
	assert.equal(calls.length, 2);
});

test('ChatGPT prompt preserves the bank mix without advanced C++ topic details or answer keys', () => {
	const prompt = buildChatGptPrompt(
		[
			{ name: 'C++', share: 0.3, topics: [{ name: 'SFINAE', weight: 2 }] },
			{ name: 'AI', share: 0.7, topics: [{ name: 'Policy gradients', weight: 3 }] }
		],
		'expert',
		6
	);
	assert.match(prompt, /C\+\+ \(30%/);
	assert.match(prompt, /AI \(70%/);
	assert.match(prompt, /Policy gradients \(weight 3\)/);
	assert.match(prompt, /Choose 6 topics/);
	assert.match(prompt, /10 numbered questions without answers/);
	assert.doesNotMatch(prompt, /SFINAE|ideal_answer/);
});
