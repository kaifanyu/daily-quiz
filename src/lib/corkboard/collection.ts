import { z } from 'zod';
import type { PublishedBoard } from './published.ts';

// Keep the original board's identity so its saves and browser drafts stay recoverable.
export const boardIdSchema = z.union([z.literal('default'), z.string().uuid()]);
export const boardNameSchema = z.string().trim().min(1, 'Give your corkboard a name.').max(100);
export type BoardSummary = {
	id: string;
	name: string;
	cardCount: number;
	threadCount: number;
	updatedAt: string;
};

export function summarizeBoard(id: string, state: PublishedBoard, updatedAt: string): BoardSummary {
	return {
		id,
		name: state.board.name || 'Untitled corkboard',
		cardCount: state.board.cards.length,
		threadCount: state.board.threads.length,
		updatedAt
	};
}
