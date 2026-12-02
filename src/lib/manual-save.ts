import { ManualDraft, type LocalDraft } from './manual-draft.ts';

export type ManualStatus = 'saved' | 'unsaved' | 'saving' | 'error';
interface Options<T> {
	scope: string;
	initial: T;
	getState: () => T;
	onChange: (value: T) => void;
	onStatus: (status: ManualStatus, message: string) => void;
	equal: (a: T, b: T) => boolean;
	merge: (base: T, local: T, remote: T) => T;
	validate: (value: unknown) => T;
	commit: (base: T, desired: T) => Promise<T>;
	autosaveIntervalMs?: number;
	storage?: {
		open(): Promise<LocalDraft<T> | undefined>;
		write(value: LocalDraft<T>): Promise<void>;
		clear(): Promise<void>;
	};
}

/** Keeps a local draft; explicit saves and optional periodic saves share one commit path. */
export class ManualSave<T> {
	dirty = false;
	saving = false;
	private base: T;
	private stopped = false;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private autosaveTimer: ReturnType<typeof setInterval> | undefined;
	private readonly storage: NonNullable<Options<T>['storage']>;
	private readonly options: Options<T>;
	constructor(options: Options<T>) {
		this.options = options;
		this.base = options.initial;
		this.storage = options.storage ?? new ManualDraft<T>(options.scope);
	}
	async open(): Promise<void> {
		const cached = await this.storage.open().catch(() => undefined);
		if (this.stopped) return;
		if (cached && !this.dirty) {
			try {
				const restored = this.options.merge(
					this.options.validate(cached.base),
					this.options.validate(cached.state),
					this.base
				);
				this.options.onChange(restored);
			} catch {
				/* Keep an unreadable older draft untouched; never replace the saved document. */
			}
		}
		this.dirty = !this.options.equal(this.base, this.options.getState());
		this.options.onStatus(this.dirty ? 'unsaved' : 'saved', '');
		const interval = this.options.autosaveIntervalMs;
		if (interval && interval > 0 && this.autosaveTimer === undefined) {
			this.autosaveTimer = setInterval(() => {
				if (this.dirty) void this.save();
			}, interval);
		}
	}
	changed(): void {
		if (this.stopped) return;
		this.dirty = true;
		if (!this.saving) this.options.onStatus('unsaved', '');
		clearTimeout(this.timer);
		this.timer = setTimeout(() => void this.cache(), 150);
	}
	async cache(): Promise<void> {
		clearTimeout(this.timer);
		await this.storage.write({ base: this.base, state: this.options.getState() }).catch(() => {});
	}
	async save(): Promise<boolean> {
		if (this.saving || this.stopped) return false;
		const sent = this.options.getState();
		this.saving = true;
		this.options.onStatus('saving', '');
		void this.cache();
		try {
			const committed = await this.options.commit(this.base, sent);
			// Navigation already preserved the local state. A late response must not
			// replace the draft belonging to a newly opened editor in this tab.
			if (this.stopped) return false;
			const current = this.options.getState();
			const next = this.options.merge(sent, current, committed);
			this.base = committed;
			this.options.onChange(next);
			this.dirty = !this.options.equal(committed, next);
			if (this.dirty) await this.cache();
			else {
				await this.storage.clear().catch(() => {});
				// Typing during the asynchronous clear is retained for the next save.
				if (!this.options.equal(committed, this.options.getState())) {
					this.dirty = true;
					await this.cache();
				}
			}
			if (!this.stopped)
				this.options.onStatus(this.dirty ? 'unsaved' : 'saved', this.dirty ? '' : 'Saved');
			return !this.dirty;
		} catch (error) {
			this.dirty = true;
			if (this.stopped) return false;
			await this.cache();
			if (!this.stopped)
				this.options.onStatus(
					'error',
					error instanceof Error
						? error.message
						: 'Not saved. Your edits are still in this browser.'
				);
			return false;
		} finally {
			this.saving = false;
		}
	}
	stop(): void {
		this.stopped = true;
		clearTimeout(this.timer);
		clearInterval(this.autosaveTimer);
		if (this.dirty) void this.cache();
	}
}
