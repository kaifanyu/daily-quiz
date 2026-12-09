#!/usr/bin/env node
/**
 * Moves images and PDFs embedded as base64 in the database into the `labbook-files`
 * Storage bucket, replacing each with its public URL. Covers the Labbook library, blog
 * posts and corkboards. Node 22.18+ (native TypeScript support).
 *
 *   node scripts/move-files-to-storage.mjs                 # dry run: reads and reports only
 *   node scripts/move-files-to-storage.mjs --apply         # uploads, then saves rows
 *   options: --env-file <path to .dev.vars>  --backup-dir <folder>
 *
 * --apply first writes every row it reads to .labbook/backups/. Saves are revision-checked,
 * so a concurrent edit makes that row fail instead of being overwritten. Re-running is
 * safe: files are named by SHA-256 and rows without embedded files are skipped.
 * Never prints credentials or note contents.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { createClient } from '@supabase/supabase-js';
import { normalizeLibrary } from '../src/lib/labbook/model.ts';
import { isBlogContent, parseBlogContent, serializeBlogContent } from '../src/lib/blogs/model.ts';
import { parseBoard } from '../src/lib/corkboard/board.ts';
import {
	FILE_BUCKET,
	MAX_STORED_FILE_BYTES,
	STORED_FILE_TYPES,
	storedFilePath
} from '../src/lib/stored-file.ts';

const projectRoot = path.resolve(import.meta.dirname, '..');

function options(args) {
	const result = {
		env: path.join(projectRoot, '.dev.vars'),
		backupDir: path.join(
			projectRoot,
			'.labbook',
			'backups',
			`storage-migration-${new Date().toISOString().replace(/[:.]/g, '-')}`
		),
		apply: false
	};
	for (let index = 0; index < args.length; index++) {
		const argument = args[index];
		if (argument === '--apply') result.apply = true;
		else if (argument === '--env-file' || argument === '--backup-dir') {
			const value = args[++index];
			if (!value || value.startsWith('--')) throw new Error(`${argument} needs a path.`);
			result[argument === '--env-file' ? 'env' : 'backupDir'] = path.resolve(value);
		} else throw new Error(`Unknown argument: ${argument}`);
	}
	return result;
}

const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(2)} MB`;
const jsonBytes = (value) =>
	Buffer.byteLength(typeof value === 'string' ? value : JSON.stringify(value));

const opts = options(process.argv.slice(2));
const env = parseEnv(await readFile(opts.env, 'utf8'));
if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY)
	throw new Error(`SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set in ${opts.env}.`);
const db = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
	auth: { persistSession: false, autoRefreshToken: false }
});
const bucket = db.storage.from(FILE_BUCKET);
console.log(opts.apply ? 'APPLY: files will be uploaded and rows saved.' : 'DRY RUN: no changes.');

async function backup(name, value) {
	if (!opts.apply) return;
	await mkdir(opts.backupDir, { recursive: true });
	await writeFile(path.join(opts.backupDir, name), JSON.stringify(value));
}

async function ensureBucket() {
	const exists = !!(await db.storage.getBucket(FILE_BUCKET)).data;
	if (exists) return console.log(`Bucket ${FILE_BUCKET}: present.`);
	if (!opts.apply) return console.log(`Bucket ${FILE_BUCKET}: missing (will be created).`);
	const { error } = await db.storage.createBucket(FILE_BUCKET, {
		public: true,
		fileSizeLimit: MAX_STORED_FILE_BYTES,
		allowedMimeTypes: Object.keys(STORED_FILE_TYPES)
	});
	if (error) throw new Error(`Could not create bucket ${FILE_BUCKET}: ${error.message}`);
	console.log(`Bucket ${FILE_BUCKET}: created.`);
}

const uploaded = new Map();
let uploadedBytes = 0;
/** Uploads one embedded data URL (once per distinct file) and returns its public URL. */
async function store(dataUrl, expectedMime) {
	const match = /^data:([^;,]+);base64,(.*)$/s.exec(dataUrl);
	if (!match || !Object.hasOwn(STORED_FILE_TYPES, match[1]))
		throw new Error('Unsupported embedded file.');
	if (expectedMime && match[1] !== expectedMime) throw new Error('Embedded file type mismatch.');
	const bytes = Buffer.from(match[2], 'base64');
	const filePath = storedFilePath(createHash('sha256').update(bytes).digest('hex'), match[1]);
	if (!uploaded.has(filePath)) {
		if (opts.apply) {
			const { error } = await bucket.upload(filePath, bytes, {
				contentType: match[1],
				cacheControl: '31536000',
				upsert: true
			});
			if (error) throw new Error(`Upload failed for ${filePath}: ${error.message}`);
		}
		uploaded.set(filePath, bucket.getPublicUrl(filePath).data.publicUrl);
		uploadedBytes += bytes.length;
	}
	return uploaded.get(filePath);
}

const failures = [];

async function migrateLibrary() {
	const { data: row, error } = await db
		.from('research_libraries')
		.select('revision,state')
		.eq('id', 'default')
		.maybeSingle();
	if (error) throw new Error(`Library read failed: ${error.message}`);
	if (!row) return console.log('Library: none saved.');
	await backup('library.json', row);
	const next = structuredClone(row.state);
	let moved = 0;
	for (const [id, attachment] of Object.entries(next.attachments)) {
		if (typeof attachment?.data !== 'string') continue;
		next.attachments[id] = {
			name: attachment.name,
			mime: attachment.mime,
			url: await store(attachment.data, attachment.mime)
		};
		moved++;
	}
	console.log(
		`Library r${row.revision}: ${moved} of ${Object.keys(next.attachments).length} attachments embedded; ${mb(jsonBytes(row.state))} -> ${mb(jsonBytes(next))}.`
	);
	if (!moved || !opts.apply) return;
	normalizeLibrary(next, { migrateScratchpads: false }); // Must pass the server's validation.
	const { data, error: saveError } = await db.rpc('save_research_library', {
		expected_revision: row.revision,
		next_state: { ...next, revision: row.revision }
	});
	if (saveError || data?.saved !== true)
		failures.push(`Library not saved (${saveError?.message ?? 'revision changed; rerun'}).`);
	else console.log(`Library saved as revision ${data.revision}.`);
}

async function migrateNotes() {
	const { data: notes, error } = await db.from('notes').select('id,content,updated_at');
	if (error) throw new Error(`Notes read failed: ${error.message}`);
	await backup('notes.json', notes);
	let before = 0,
		after = 0,
		changed = 0;
	for (const note of notes) {
		before += jsonBytes(note.content);
		if (!isBlogContent(note.content)) {
			after += jsonBytes(note.content);
			if (note.content.includes('data:image/'))
				console.log(`Note ${note.id}: not a blog post but contains embedded images; skipped.`);
			continue;
		}
		const document = parseBlogContent(note.content);
		let moved = 0;
		for (const [id, attachment] of Object.entries(document.attachments)) {
			if (typeof attachment.data !== 'string') continue;
			document.attachments[id] = {
				name: attachment.name,
				mime: attachment.mime,
				url: await store(attachment.data, attachment.mime)
			};
			moved++;
		}
		const content = moved ? serializeBlogContent(document) : note.content;
		after += jsonBytes(content);
		if (!moved) continue;
		changed++;
		if (!opts.apply) continue;
		// Editors use updated_at as the post revision; advancing it makes open tabs refresh.
		const updatedAt = new Date(Math.max(Date.now(), Date.parse(note.updated_at) + 1)).toISOString();
		const { data, error: saveError } = await db
			.from('notes')
			.update({ content, updated_at: updatedAt })
			.eq('id', note.id)
			.eq('updated_at', note.updated_at)
			.select('id');
		if (saveError || data?.length !== 1)
			failures.push(
				`Post ${note.id} not saved (${saveError?.message ?? 'edited meanwhile; rerun'}).`
			);
	}
	console.log(
		`Blog posts: ${changed} of ${notes.length} rows had embedded images; ${mb(before)} -> ${mb(after)}.`
	);
}

async function migrateBoards() {
	const { data: boards, error } = await db.from('research_corkboards').select('id,revision,board');
	if (error) throw new Error(`Corkboards read failed: ${error.message}`);
	await backup('corkboards.json', boards);
	let before = 0,
		after = 0,
		changed = 0;
	for (const row of boards) {
		const next = structuredClone(row.board);
		let moved = 0;
		for (const card of next.cards ?? []) {
			if (typeof card.image === 'string' && card.image.startsWith('data:')) {
				card.image = await store(card.image);
				moved++;
			}
			for (const [id, image] of Object.entries(card.attachments ?? {})) {
				if (typeof image?.data !== 'string') continue;
				card.attachments[id] = {
					name: image.name,
					mime: image.mime,
					url: await store(image.data, image.mime)
				};
				moved++;
			}
		}
		before += jsonBytes(row.board);
		after += jsonBytes(next);
		if (!moved) continue;
		changed++;
		if (!opts.apply) continue;
		const { data, error: saveError } = await db.rpc('save_named_research_corkboard', {
			board_id: row.id,
			expected_revision: row.revision,
			next_board: parseBoard(next)
		});
		if (saveError || data?.saved !== true)
			failures.push(
				`Board ${row.id} not saved (${saveError?.message ?? 'revision changed; rerun'}).`
			);
	}
	console.log(
		`Corkboards: ${changed} of ${boards.length} boards had embedded images; ${mb(before)} -> ${mb(after)}.`
	);
}

await ensureBucket();
await migrateLibrary();
await migrateNotes();
await migrateBoards();
console.log(
	`${uploaded.size} distinct files, ${mb(uploadedBytes)} ${opts.apply ? 'uploaded' : 'to upload'}.`
);
if (opts.apply) console.log(`Backups: ${opts.backupDir}`);
if (failures.length) {
	console.error(failures.join('\n'));
	process.exitCode = 1;
}
