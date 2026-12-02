import { isModernBlogContent, legacyNoteConcept } from '../../blogs/legacy.ts';
import { MAX_LIBRARY_BYTES, normalizeLibrary, sameRecord } from '../../labbook/model.ts';
import type { Concept, Library } from '../../labbook/types.ts';
import type { Note } from '../../types/quiz.ts';
import { getDb } from '../services';
import { LabbookStorageError, readLibrary, saveLibrary } from './storage';

export interface LegacyNoteSnapshot {
	notes: Note[];
	library: Library;
}

export interface LegacyNoteMigrationRequest {
	expectedNotes: Note[];
	expectedRevision: number;
	dryRun?: boolean;
}

export interface LegacyNoteMigrationServices {
	readNotes(): Promise<Note[]>;
	readLibrary(): Promise<Library>;
	saveLibrary(state: Library): Promise<{ revision: number }>;
	removeUnchangedNote(note: Note): Promise<boolean>;
}

const legacy = (notes: Note[]) => notes.filter((note) => !isModernBlogContent(note.content));
const sorted = (notes: Note[]) => [...notes].sort((left, right) => left.id.localeCompare(right.id));
const conflict = (message: string): never => {
	throw new LabbookStorageError('migration_conflict', message, 409);
};

/** Pure dry-run: leaves both inputs untouched and refuses ID collisions instead of overwriting. */
export function planLegacyNoteMigration(notes: Note[], library: Library) {
	const state = normalizeLibrary(library).state;
	const concepts: Concept[] = [];
	const ids = new Set<string>();
	let alreadyPresent = 0;
	for (const note of legacy(notes)) {
		if (ids.has(note.id)) conflict('The migration snapshot contains duplicate note IDs.');
		ids.add(note.id);
		const concept = legacyNoteConcept(note);
		const existing = [...state.papers, ...state.concepts].find((entry) => entry.id === concept.id);
		if (existing) {
			if (!sameRecord(existing, concept)) {
				conflict(
					`Concept ${concept.id} already exists with different content. No notes were changed.`
				);
			}
			alreadyPresent++;
		} else {
			state.concepts.push(concept);
		}
		concepts.push(concept);
	}
	const validated = normalizeLibrary(state).state;
	if (new TextEncoder().encode(JSON.stringify(validated)).byteLength > MAX_LIBRARY_BYTES) {
		throw new LabbookStorageError(
			'library_too_large',
			'Migrating the notes would exceed the 50 MB library limit.',
			413
		);
	}
	return {
		state: validated,
		concepts,
		added: concepts.length - alreadyPresent,
		alreadyPresent,
		skippedModern: notes.length - concepts.length
	};
}

/** Testable migration core. A backup-bound snapshot and verified CAS save precede every deletion. */
export async function runLegacyNoteMigration(
	services: LegacyNoteMigrationServices,
	request: LegacyNoteMigrationRequest
) {
	const [notes, library] = await Promise.all([services.readNotes(), services.readLibrary()]);
	const sources = legacy(notes);
	if (
		!Number.isSafeInteger(request.expectedRevision) ||
		library.revision !== request.expectedRevision ||
		!sameRecord(sorted(sources), sorted(request.expectedNotes))
	) {
		conflict(
			'Legacy notes or the library changed after the backup. Take a fresh snapshot before migrating.'
		);
	}
	const plan = planLegacyNoteMigration(notes, library);
	const result = {
		added: plan.added,
		alreadyPresent: plan.alreadyPresent,
		skippedModern: plan.skippedModern,
		deleted: 0,
		retained: [] as string[],
		revision: library.revision,
		dryRun: request.dryRun === true
	};
	if (request.dryRun || !sources.length) return result;
	if (plan.added) {
		const saved = await services.saveLibrary(plan.state);
		if (saved.revision !== library.revision + 1) {
			throw new LabbookStorageError(
				'migration_unconfirmed',
				'The concept save was not confirmed. All source notes remain.',
				503
			);
		}
		result.revision = saved.revision;
	}
	const verified = await services.readLibrary();
	if (
		verified.revision < result.revision ||
		plan.concepts.some(
			(concept) =>
				!sameRecord(
					verified.concepts.find((entry) => entry.id === concept.id),
					concept
				)
		)
	) {
		conflict('The saved concepts could not be verified. All source notes remain.');
	}
	result.revision = verified.revision;
	for (const note of sources) {
		// An edit after the snapshot keeps its original row. No image bucket is ever touched.
		if (await services.removeUnchangedNote(note)) result.deleted++;
		else result.retained.push(note.id);
	}
	return result;
}

function servicesFor(platform: App.Platform | undefined): LegacyNoteMigrationServices {
	const db = getDb(platform);
	return {
		async readNotes() {
			const notes: Note[] = [];
			for (let offset = 0; ; offset += 500) {
				const { data, error } = await db
					.from('notes')
					.select('*')
					.order('id')
					.range(offset, offset + 499);
				if (error)
					throw new LabbookStorageError(
						'migration_unavailable',
						'Legacy notes could not be read. No source notes were changed.',
						503
					);
				notes.push(...((data ?? []) as Note[]));
				if (!data || data.length < 500) return notes;
			}
		},
		readLibrary: () => readLibrary(platform),
		saveLibrary: (state) => saveLibrary(platform, state),
		async removeUnchangedNote(note) {
			const { data, error } = await db
				.from('notes')
				.delete()
				.eq('id', note.id)
				.eq('updated_at', note.updated_at)
				.select('id');
			if (error)
				throw new LabbookStorageError(
					'migration_cleanup_failed',
					'Concepts were saved, but some source notes remain. Take a fresh snapshot and retry; image files were preserved.',
					503
				);
			return data?.length === 1;
		}
	};
}

export async function readLegacyNoteSnapshot(
	platform: App.Platform | undefined
): Promise<LegacyNoteSnapshot> {
	const services = servicesFor(platform);
	const [notes, library] = await Promise.all([services.readNotes(), services.readLibrary()]);
	return { notes: legacy(notes), library };
}

export function migrateLegacyNotes(
	platform: App.Platform | undefined,
	request: LegacyNoteMigrationRequest
) {
	return runLegacyNoteMigration(servicesFor(platform), request);
}
