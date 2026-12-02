import { mkdir, readFile, rename, writeFile, unlink, readdir, stat, rmdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import {
	emptyPublishedBoard,
	parsePublishedBoard,
	type PublishedBoard
} from '../../corkboard/published.ts';
import { acquireLock } from '../labbook/local.ts';
import { boardIdSchema, summarizeBoard, type BoardSummary } from '../../corkboard/collection.ts';

const directory = (id = 'default') => {
	boardIdSchema.parse(id);
	const root = resolve(process.env.LABBOOK_LOCAL_DIR || '.labbook', 'corkboard');
	return id === 'default' ? root : join(root, id);
};
export async function readLocalBoard(id = 'default'): Promise<PublishedBoard> {
	try {
		return parsePublishedBoard(
			JSON.parse(await readFile(join(directory(id), 'state.json'), 'utf8'))
		);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
			if (id === 'default') return emptyPublishedBoard();
			throw Object.assign(new Error('Corkboard not found'), { status: 404 });
		}
		throw error;
	}
}
export async function listLocalBoards(): Promise<BoardSummary[]> {
	let entries;
	try {
		entries = await readdir(directory(), { withFileTypes: true });
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
		throw error;
	}
	const ids = entries
		.filter(
			(entry) =>
				entry.isDirectory() &&
				boardIdSchema.safeParse(entry.name).success &&
				entry.name !== 'default'
		)
		.map((entry) => entry.name);
	if (entries.some((entry) => entry.isFile() && entry.name === 'state.json')) ids.push('default');
	return Promise.all(
		ids.map(async (id) => {
			const state = await readLocalBoard(id);
			const info = await stat(join(directory(id), 'state.json'));
			return summarizeBoard(id, state, info.mtime.toISOString());
		})
	);
}
export async function createLocalBoard(id: string, state: PublishedBoard): Promise<void> {
	const dir = directory(id);
	const temporary = `${dir}.creating`;
	await mkdir(directory(), { recursive: true });
	await mkdir(temporary);
	try {
		await writeFile(join(temporary, 'state.json'), JSON.stringify(state), {
			encoding: 'utf8',
			flag: 'wx'
		});
		await rename(temporary, dir);
	} finally {
		await unlink(join(temporary, 'state.json')).catch(() => {});
		await rmdir(temporary).catch(() => {});
	}
}
export async function saveLocalBoard(
	state: PublishedBoard,
	id = 'default'
): Promise<{ revision: number }> {
	const dir = directory(id);
	// Only the original board can be created by its first save. A missing named
	// board must not leave an empty directory that breaks collection listing.
	if (id === 'default') await mkdir(dir, { recursive: true });
	else await readLocalBoard(id);
	const release = await acquireLock(dir);
	const temporary = join(dir, `${crypto.randomUUID()}.tmp`);
	try {
		const current = await readLocalBoard(id);
		if (current.revision !== state.revision)
			throw Object.assign(new Error('Revision conflict'), { status: 409 });
		const next = { ...state, revision: current.revision + 1 };
		await writeFile(temporary, JSON.stringify(next), 'utf8');
		await writeFile(join(dir, 'previous.json'), JSON.stringify(current), 'utf8');
		await rename(temporary, join(dir, 'state.json'));
		return { revision: next.revision };
	} finally {
		await unlink(temporary).catch(() => {});
		await release();
	}
}
