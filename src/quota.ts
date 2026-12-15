/**
 * The persisted per-engine quota: a JSON counter file that survives process
 * restarts. The session pacer and cache regulate repeats and frequency; the
 * quota regulates the monthly (or daily) spend that an upstream 429 would
 * punish. A counter that is a little low (parallel sessions on the same IP)
 * is safer than one that is high.
 */

import {existsSync, mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, join} from 'node:path';
import type {Engine} from './types.js';

export type Quota = {limit: number; window: 'day' | 'month'};

type Entry = {window: Quota['window']; count: number; resetAt: number};
type State = Record<string, Entry>;

/**
 * Resolve the quota file path.
 *
 * Precedence: `PI_WEBSEARCH_STATE` (a full path, for tests and deployments);
 * Windows `%LOCALAPPDATA%\pi-websearch\quota.json`; elsewhere
 * `~/.cache/pi-websearch/quota.json`.
 */
export function quotaPath(options: {env?: Record<string, string>; platform?: string} = {}): string {
	const env = options.env ?? process.env;
	if (env.PI_WEBSEARCH_STATE) return env.PI_WEBSEARCH_STATE;
	if ((options.platform ?? process.platform) === 'win32') {
		if (env.LOCALAPPDATA) return join(env.LOCALAPPDATA, 'pi-websearch', 'quota.json');
		return join(homedir(), 'pi-websearch', 'quota.json');
	}
	return join(homedir(), '.cache', 'pi-websearch', 'quota.json');
}

export class QuotaStore {
	constructor(
		readonly path: string,
		private readonly now: () => number = () => Date.now(),
	) {}

	/** One request from the engine's window; the window is rolled first. */
	reserve(name: string, quota: Quota): {ok: boolean; remaining: number; retryAfterMs: number} {
		const state = this.read();
		const entry = roll(state[name], quota, this.now());
		if (entry.count >= quota.limit) {
			return {ok: false, remaining: 0, retryAfterMs: Math.max(0, entry.resetAt - this.now())};
		}
		entry.count += 1;
		state[name] = entry;
		this.write(state);
		return {ok: true, remaining: quota.limit - entry.count, retryAfterMs: 0};
	}

	/** An engine 429 means the window is spent: park it until the next rollover. */
	exhaust(name: string, quota: Quota): void {
		const state = this.read();
		const entry = roll(state[name], quota, this.now());
		entry.count = quota.limit;
		state[name] = entry;
		this.write(state);
	}

	private read(): State {
		if (!existsSync(this.path)) return {};
		try {
			return JSON.parse(readFileSync(this.path, 'utf8')) as State;
		} catch {
			// A corrupt counter is worth less than a fresh one.
			return {};
		}
	}

	/** Atomic write: a temp file plus rename, so a crash never truncates the file. */
	private write(state: State): void {
		mkdirSync(dirname(this.path), {recursive: true});
		const tmp = `${this.path}.tmp`;
		writeFileSync(tmp, JSON.stringify(state, null, 2));
		renameSync(tmp, this.path);
	}
}

/** A new entry, or the same one when it still lives in the same window. */
function roll(entry: Entry | undefined, quota: Quota, now: number): Entry {
	if (!entry || entry.window !== quota.window || now >= entry.resetAt) {
		return {window: quota.window, count: 0, resetAt: windowEnd(now, quota.window)};
	}
	return entry;
}

/** The end of the current local day, or of the current month. */
function windowEnd(now: number, window: Quota['window']): number {
	const start = new Date(now);
	const end = new Date(start);
	if (window === 'day') {
		end.setDate(start.getDate() + 1);
	} else {
		end.setMonth(start.getMonth() + 1, 1);
	}
	end.setHours(0, 0, 0, 0);
	return end.getTime();
}

export interface QuotaGate {
	reserve(engine: Engine): {ok: boolean; remaining: number; retryAfterMs: number};
	exhaust(engine: Engine): void;
}

/**
 * Bind a store to a search: an engine's quota comes from the config override
 * (`quota` by engine name), else the recipe. Engines without a quota pass
 * through untouched.
 */
export function quotaGate(
	store: QuotaStore | undefined,
	overrides: Record<string, Quota> = {},
): QuotaGate | undefined {
	if (!store) return undefined;
	return {
		reserve(engine) {
			const quota = overrides[engine.name] ?? engine.quota;
			return quota
				? store.reserve(engine.name, quota)
				: {ok: true, remaining: Number.POSITIVE_INFINITY, retryAfterMs: 0};
		},
		exhaust(engine) {
			const quota = overrides[engine.name] ?? engine.quota;
			if (quota) store.exhaust(engine.name, quota);
		},
	};
}
