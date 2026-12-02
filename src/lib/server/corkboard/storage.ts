import type { RequestEvent } from '@sveltejs/kit';
import {
	emptyPublishedBoard,
	parsePublishedBoard,
	MAX_BOARD_BYTES,
	MAX_REVISION,
	type PublishedBoard
} from '$lib/corkboard/published';
import { getDb } from '$lib/server/services';
import { isLocalNotebook } from '$lib/server/labbook/auth';
import { boardIdSchema, boardNameSchema, type BoardSummary } from '$lib/corkboard/collection';
import { emptyBoard } from '$lib/corkboard/board';

export async function listPublishedBoards(event: RequestEvent): Promise<BoardSummary[]> {
	if (isLocalNotebook(event)) return (await import('./local')).listLocalBoards();
	const { data, error } = await getDb(event.platform)
		.from('research_corkboards')
		.select('id,name,card_count,thread_count,updated_at')
		.order('updated_at', { ascending: false });
	if (error) throw new Error('Corkboard storage unavailable');
	return (data ?? []).map((row) => ({
		id: row.id,
		name: row.name || 'Untitled corkboard',
		cardCount: row.card_count,
		threadCount: row.thread_count,
		updatedAt: row.updated_at
	}));
}

export async function createPublishedBoard(event: RequestEvent, name: unknown): Promise<string> {
	const board = { ...emptyBoard(), name: boardNameSchema.parse(name) };
	const id = crypto.randomUUID();
	if (isLocalNotebook(event)) {
		await (await import('./local')).createLocalBoard(id, { revision: 1, board });
	} else {
		const { error } = await getDb(event.platform)
			.from('research_corkboards')
			.insert({ id, revision: 1, board });
		if (error) throw new Error('Corkboard storage unavailable');
	}
	return id;
}

export async function readPublishedBoard(
	event: RequestEvent,
	id = 'default'
): Promise<PublishedBoard> {
	boardIdSchema.parse(id);
	if (isLocalNotebook(event)) return (await import('./local')).readLocalBoard(id);
	const { data, error } = await getDb(event.platform)
		.from('research_corkboards')
		.select('revision,board')
		.eq('id', id)
		.maybeSingle();
	if (error) throw new Error('Corkboard storage unavailable');
	if (!data && id !== 'default')
		throw Object.assign(new Error('Corkboard not found'), { status: 404 });
	return data ? parsePublishedBoard(data) : emptyPublishedBoard();
}

export async function savePublishedBoard(event: RequestEvent, raw: unknown, id = 'default') {
	boardIdSchema.parse(id);
	let state: PublishedBoard;
	try {
		state = parsePublishedBoard(raw);
	} catch {
		throw Object.assign(new Error('Invalid corkboard data. Export a backup and reload.'), {
			status: 400
		});
	}
	if (state.revision >= MAX_REVISION)
		throw Object.assign(new Error('Revision limit reached.'), { status: 409 });
	if (new TextEncoder().encode(JSON.stringify(state)).byteLength > MAX_BOARD_BYTES)
		throw Object.assign(
			new Error('The board exceeds 20 MB. Export a backup and reduce image sizes.'),
			{ status: 413 }
		);
	if (isLocalNotebook(event)) return (await import('./local')).saveLocalBoard(state, id);
	const { data, error } = await getDb(event.platform).rpc('save_named_research_corkboard', {
		board_id: id,
		expected_revision: state.revision,
		next_board: state.board
	});
	if (error) throw new Error('Corkboard storage unavailable');
	if (data?.missing === true)
		throw Object.assign(new Error('Corkboard not found'), { status: 404 });
	if (data?.saved === false) throw Object.assign(new Error('Revision conflict'), { status: 409 });
	if (data?.saved !== true || data.revision !== state.revision + 1)
		throw new Error('Unconfirmed save');
	return { revision: data.revision as number };
}
