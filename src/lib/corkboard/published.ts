import { z } from 'zod';
import { emptyBoard, parseBoard, type Board } from './board.ts';

export const MAX_BOARD_BYTES = 20 * 1024 * 1024;
export const MAX_REVISION = Number.MAX_SAFE_INTEGER - 1;
export type PublishedBoard = { revision: number; board: Board };
export const emptyPublishedBoard = (): PublishedBoard => ({ revision: 0, board: emptyBoard() });

export function parsePublishedBoard(raw: unknown): PublishedBoard {
	const value = z
		.object({
			revision: z.number().int().min(0).max(MAX_REVISION),
			board: z.unknown()
		})
		.parse(raw);
	return { revision: value.revision, board: parseBoard(value.board) };
}

export function boardContent(board: Board): string {
	const { camera: _camera, ...content } = board;
	return JSON.stringify(content);
}
