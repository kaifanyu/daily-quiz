import { z } from 'zod';
import { SHORT_ANSWER_COUNT } from '../../quiz-format';

/** New quizzes contain paragraph responses only. Legacy coding flags remain in stored types. */
export const aiShortAnswerSchema = z.object({
	question: z.string().min(8),
	ideal_answer: z.string().min(1),
	rubric_notes: z.array(z.string().min(1)).min(1),
	topic_tags: z.array(z.string().min(1)).min(1),
	is_coding_question: z.literal(false).optional()
});

export const aiShortAnswerBatchSchema = z.object({
	questions: z.array(aiShortAnswerSchema).length(SHORT_ANSWER_COUNT)
});

export const aiSourceSummarySchema = z.object({
	summary: z.string().min(1),
	topic_tags: z.array(z.string())
});

export type AiShortAnswer = z.infer<typeof aiShortAnswerSchema>;
export type AiSourceSummary = z.infer<typeof aiSourceSummarySchema>;
