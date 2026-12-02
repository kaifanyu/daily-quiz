import { validateBlogDocument } from './model.ts';
import {
	applyChanges,
	attachmentDigest,
	changesBetween,
	hasChanges,
	type BlogSnapshot,
	type BlogChanges,
	type BlogSaveAck,
	type BlogReadSnapshot
} from './sync-model.ts';
import { mergeBlogSnapshots } from './merge.ts';

export interface SyncState {
	status: 'saved' | 'unsaved' | 'saving' | 'error' | 'conflict';
	message: string;
	pending: boolean;
	base: BlogSnapshot;
	local: BlogSnapshot;
	remote?: BlogSnapshot;
	conflicts: string[];
}
interface Options {
	initial: BlogSnapshot;
	fetch?: typeof fetch;
	onState: (state: SyncState) => void;
	onRemote: (snapshot: BlogSnapshot) => void;
	onSaved?: (revision: string) => void;
	debounceMs?: number;
	retryMs?: number;
	timeoutMs?: number;
}
class SyncError extends Error {
	retry: boolean;
	constructor(message: string, retry = true) {
		super(message);
		this.retry = retry;
	}
}

// Snapshots own their mutable envelope; image bytes remain immutable and shared.
function copy(value: BlogSnapshot): BlogSnapshot {
	return {
		...value,
		title: value.title.trim() || 'Untitled post',
		category: value.category.trim() || 'General',
		document: { ...value.document, attachments: { ...value.document.attachments } }
	};
}

/** One ordered request stream per editor, with a confirmed baseline and a separate live draft. */
export function createBlogSync(options: Options) {
	let base = copy(options.initial),
		local = copy(options.initial);
	let remote: BlogSnapshot | undefined;
	let conflicts: string[] = [];
	let status: SyncState['status'] = 'saved',
		message = '';
	let active: Promise<boolean> | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let controller: AbortController | undefined;
	let stopped = false,
		retryCount = 0,
		needsRefresh = false;
	// A failed response may have committed. Retry this exact batch before newer edits.
	let uncertain: { base: BlogSnapshot; sent: BlogSnapshot; changes: BlogChanges } | undefined;
	const request = options.fetch ?? globalThis.fetch;
	const url = `/api/notes/${encodeURIComponent(base.id)}`;
	const pending = () => hasChanges(changesBetween(base, local));
	const state = (): SyncState => ({
		status,
		message,
		pending: pending() || !!uncertain || needsRefresh,
		base,
		local,
		remote,
		conflicts
	});
	const emit = () => {
		if (!stopped) options.onState(state());
	};
	function schedule(delay = options.debounceMs ?? 1200) {
		if (timer) clearTimeout(timer);
		if (!stopped && !remote)
			timer = setTimeout(() => {
				timer = undefined;
				void flush();
			}, delay);
	}
	async function http(path: string, init?: RequestInit) {
		controller = new AbortController();
		const abort = controller;
		const timeout = setTimeout(() => abort.abort(), options.timeoutMs ?? 15_000);
		try {
			const response = await request(path, { ...init, cache: 'no-store', signal: abort.signal });
			// Include body consumption in the timeout; a stalled response body must not lock saving.
			const body: unknown =
				response.status === 304 ? undefined : await response.json().catch(() => undefined);
			return { response, body };
		} finally {
			clearTimeout(timeout);
			if (controller === abort) controller = undefined;
		}
	}
	function failure(response: Response, body: unknown): never {
		const retry = ![400, 401, 403, 413, 422].includes(response.status);
		const detail =
			body && typeof body === 'object' && 'message' in body && typeof body.message === 'string'
				? body.message
				: '';
		throw new SyncError(
			response.status === 401
				? 'Your sign-in expired. Sign in in another tab, then retry. Your draft stays here.'
				: detail ||
						'The connection was interrupted. Reconnecting automatically; your draft stays here.',
			retry
		);
	}
	async function read(force = false): Promise<BlogSnapshot | undefined> {
		const attachments = base.document.attachments;
		const digest = await attachmentDigest(attachments).catch(() => undefined);
		if (stopped) throw new SyncError('This view was closed.', false);
		const query = new URLSearchParams();
		if (!force) query.set('since', base.updated_at);
		if (digest) query.set('attachments_digest', digest);
		const { response, body } = await http(`${url}?${query}`);
		if (response.status === 304) return;
		if (!response.ok) failure(response, body);
		const value = body as BlogReadSnapshot | undefined;
		if (
			!value ||
			value.id !== base.id ||
			typeof value.updated_at !== 'string' ||
			typeof value.title !== 'string' ||
			typeof value.category !== 'string' ||
			typeof value.pinned !== 'boolean'
		)
			throw new SyncError('The server did not confirm the latest version. Retrying automatically.');
		if (value.attachments_unchanged) {
			if (!digest)
				throw new SyncError('The server could not confirm this post’s images. Retrying.');
			return { ...value, document: { ...validateBlogDocument(value.document), attachments } };
		}
		return { ...value, document: validateBlogDocument(value.document) };
	}
	function reconcile(latest: BlogSnapshot) {
		if (!pending() && !uncertain) {
			// A clean reading/editor view adopts the authoritative snapshot directly,
			// including image changes made by older editor versions.
			base = latest;
			local = copy(latest);
			remote = undefined;
			conflicts = [];
			status = 'saved';
			message = '';
			options.onRemote(local);
			emit();
			return true;
		}
		const result = mergeBlogSnapshots(base, local, latest);
		if (!result.snapshot) {
			remote = latest;
			conflicts = result.conflicts;
			status = 'conflict';
			message =
				'Both views changed the same part of this post. Both versions are preserved. Review the saved version below, then choose which conflicting edits to keep.';
			emit();
			return false;
		}
		base = latest;
		local = copy(result.snapshot);
		remote = undefined;
		conflicts = [];
		status = pending() ? 'unsaved' : 'saved';
		message = '';
		options.onRemote(local);
		emit();
		return true;
	}
	function failed(reason: unknown, saving: boolean) {
		if (stopped) return;
		if (!saving && !pending() && !remote) return; // Background read failures do not imply a failed save.
		status = remote ? 'conflict' : 'error';
		message =
			reason instanceof SyncError
				? reason.message
				: 'The connection was interrupted. Reconnecting automatically; your draft stays here.';
		emit();
		if (!(reason instanceof SyncError) || reason.retry) {
			schedule(Math.min(30_000, (options.retryMs ?? 1000) * 2 ** Math.min(retryCount++, 5)));
		}
	}
	async function saveLoop() {
		try {
			for (let batches = 0; !stopped && batches < 10; batches++) {
				if (remote) return false;
				if (needsRefresh) {
					const latest = await read(true);
					if (stopped) return false;
					needsRefresh = false;
					if (latest && !reconcile(latest)) return false;
				}
				if (!uncertain && !pending()) {
					status = 'saved';
					message = '';
					emit();
					return true;
				}
				const batch = uncertain ?? {
					base,
					sent: applyChanges(base, changesBetween(base, local)),
					changes: changesBetween(base, local)
				};
				uncertain = batch;
				status = 'saving';
				message = '';
				emit();
				const { response, body } = await http(url, {
					method: 'PATCH',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({
						protocol: 2,
						expected_updated_at: batch.base.updated_at,
						changes: batch.changes
					})
				});
				if (stopped) return false;
				if (response.status === 409) {
					const latest = await read(true);
					if (stopped) return false;
					uncertain = undefined;
					if (latest && !reconcile(latest)) return false;
					continue;
				}
				if (!response.ok) {
					if ([400, 401, 403, 413, 422].includes(response.status)) uncertain = undefined;
					failure(response, body);
				}
				const ack = body as BlogSaveAck | undefined;
				if (!ack || ack.id !== base.id || typeof ack.updated_at !== 'string')
					throw new SyncError('The server did not confirm this save. Retrying automatically.');
				base = { ...batch.sent, updated_at: ack.updated_at };
				local = { ...local, updated_at: ack.updated_at };
				uncertain = undefined;
				retryCount = 0;
				needsRefresh = !!ack.refresh;
				options.onSaved?.(ack.updated_at);
				status = pending() || needsRefresh ? 'unsaved' : 'saved';
				message = '';
				emit();
			}
			if (!stopped) schedule(0);
			return false;
		} catch (reason) {
			failed(reason, true);
			return false;
		}
	}
	async function flush(): Promise<boolean> {
		if (timer) clearTimeout(timer);
		timer = undefined;
		if (stopped || remote) return false;
		if (active) {
			if (!(await active)) return false;
			return flush();
		}
		const task = saveLoop();
		active = task;
		try {
			return await task;
		} finally {
			if (active === task) active = undefined;
		}
	}
	async function refresh() {
		if (stopped || active || uncertain || needsRefresh) return;
		const task = (async () => {
			try {
				const latest = await read(!!remote);
				if (stopped) return false;
				if (latest) reconcile(latest);
				if (pending() && !remote) schedule();
				return true;
			} catch (reason) {
				failed(reason, false);
				return false;
			}
		})();
		active = task;
		try {
			await task;
		} finally {
			if (active === task) active = undefined;
		}
	}
	function update(next: BlogSnapshot) {
		if (stopped) return;
		local = copy(next);
		status = remote ? 'conflict' : active ? 'saving' : pending() ? 'unsaved' : 'saved';
		if (!remote) message = '';
		emit();
		schedule();
	}
	function restore(draft: BlogSnapshot, draftBase: BlogSnapshot) {
		// Recovery uses the version the draft was actually based on, never today's revision.
		const current = base;
		base = copy(draftBase);
		local = copy(draft);
		uncertain = undefined;
		needsRefresh = false;
		const ok = reconcile(current);
		if (ok && pending()) schedule();
		return ok;
	}
	function resolve(next: BlogSnapshot) {
		if (!remote) return;
		base = remote;
		remote = undefined;
		conflicts = [];
		local = copy(next);
		local.updated_at = base.updated_at;
		uncertain = undefined;
		status = pending() ? 'unsaved' : 'saved';
		message = '';
		options.onRemote(local);
		emit();
		if (pending()) schedule();
	}
	function stop() {
		stopped = true;
		if (timer) clearTimeout(timer);
		controller?.abort();
	}
	return { update, flush, refresh, restore, resolve, stop, getState: state };
}

/** Revision notifications carry no article text or images. Polling also covers other devices. */
export function watchBlogRevision(
	id: string,
	refresh: () => void,
	reconnect: () => void = refresh
) {
	let channel: BroadcastChannel | undefined;
	try {
		channel = new BroadcastChannel(`labbook-blog:${id}`);
		channel.onmessage = () => refresh();
	} catch {
		/* polling fallback */
	}
	const visible = () => {
		if (document.visibilityState === 'visible') {
			reconnect();
			refresh();
		}
	};
	const online = () => {
		reconnect();
		refresh();
	};
	const interval = setInterval(() => {
		if (document.visibilityState === 'visible' && navigator.onLine) refresh();
	}, 30_000);
	document.addEventListener('visibilitychange', visible);
	window.addEventListener('online', online);
	window.addEventListener('focus', visible);
	return {
		publish(revision: string) {
			try {
				channel?.postMessage({ revision });
			} catch {
				/* polling fallback */
			}
		},
		stop() {
			clearInterval(interval);
			channel?.close();
			document.removeEventListener('visibilitychange', visible);
			window.removeEventListener('online', online);
			window.removeEventListener('focus', visible);
		}
	};
}
