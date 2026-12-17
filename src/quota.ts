/**
 * The persisted per-engine state: a JSON file that survives process restarts.
 * The session pacer and cache regulate repeats and frequency; the quota
 * regulates the monthly (or daily) spend that an upstream 429 would punish,
 * and the cooldown records a `Retry-After` park so a restart does not
 * immediately re-hit a rate-limited engine. A counter that is a little low
 * (parallel sessions on the same IP) is safer than one that is high.
 */

import {existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, join, posix, win32} from 'node:path';
import type {Engine} from './types.js';

export type Quota = {limit: number; window: 'day' | 'month'};

type Entry = {window: Quota['window']; count: number; resetAt: number};

/** The file format: version 2 separates quotas from cooldowns. */
type State = {
	version: 2;
	quotas: Record<string, Entry>;
	/** Engine name -> epoch ms until which the engine is parked. */
	cooldowns: Record<string, number>;
};

/**
 * Resolve the quota file path.
 *
 * Precedence: `PI_KEYLESS_SEARCH_STATE` (a full path, for tests and deployments);
 * Windows `%LOCALAPPDATA%\pi-keyless-search\quota.json`; elsewhere
 * `~/.cache/pi-keyless-search/quota.json`.
 */
export function quotaPath(options: {env?: Record<string, string>; platform?: string} = {}): string {
	const env = options.env ?? process.env;
	const platform = options.platform ?? process.platform;
	// Join with the target platform's separator (see configPath).
	const joinFor = platform === 'win32' ? win32.join : posix.join;
	if (env.PI_KEYLESS_SEARCH_STATE) return env.PI_KEYLESS_SEARCH_STATE;
	if (platform === 'win32') {
		if (env.LOCALAPPDATA) return joinFor(env.LOCALAPPDATA, 'pi-keyless-search', 'quota.json');
		return joinFor(homedir(), 'pi-keyless-search', 'quota.json');
	}
	return joinFor(homedir(), '.cache', 'pi-keyless-search', 'quota.json');
}

export class QuotaStore {
	constructor(
		readonly path: string,
		private readonly now: () => number = () => Date.now(),
	) {}

	/** One request from the engine's window; the window is rolled first. */
	reserve(name: string, quota: Quota): {ok: boolean; remaining: number; retryAfterMs: number} {
		const state = this.read();
		const entry = roll(state.quotas[name], quota, this.now());
		if (entry.count >= quota.limit) {
			return {ok: false, remaining: 0, retryAfterMs: Math.max(0, entry.resetAt - this.now())};
		}
		entry.count += 1;
		state.quotas[name] = entry;
		this.write(state);
		return {ok: true, remaining: quota.limit - entry.count, retryAfterMs: 0};
	}

	/** An engine 429 means the window is spent: park it until the next rollover. */
	exhaust(name: string, quota: Quota): void {
		const state = this.read();
		const entry = roll(state.quotas[name], quota, this.now());
		entry.count = quota.limit;
		state.quotas[name] = entry;
		this.write(state);
	}

	/** Whether the window is already spent, without spending a unit. */
	spent(name: string, quota: Quota): {spent: boolean; retryAfterMs: number} {
		const entry = roll(this.read().quotas[name], quota, this.now());
		return {
			spent: entry.count >= quota.limit,
			retryAfterMs: Math.max(0, entry.resetAt - this.now()),
		};
	}

	/** Park an engine for `ms` because the server asked us to back off. */
	park(name: string, ms: number): void {
		if (ms <= 0) return;
		const state = this.read();
		state.cooldowns[name] = Math.max(state.cooldowns[name] ?? 0, this.now() + ms);
		this.write(state);
	}

	/** How long the engine is still parked, in ms; 0 when it is free. */
	parkedUntil(name: string): number {
		return this.parked()[name] ?? 0;
	}

	/** Remaining park per engine, in ms: one file read for a whole search. */
	parked(): Record<string, number> {
		const now = this.now();
		const remaining: Record<string, number> = {};
		for (const [name, until] of Object.entries(this.read().cooldowns)) {
			const left = until - now;
			if (left > 0) remaining[name] = left;
		}
		return remaining;
	}

	/** The stored counters and parks, for diagnostics. */
	snapshot(): {quotas: Record<string, Entry>; cooldowns: Record<string, number>} {
		const state = this.read();
		return {quotas: state.quotas, cooldowns: state.cooldowns};
	}

	/** Delete the state file: quotas and parks start fresh. */
	clear(): boolean {
		if (!existsSync(this.path)) return false;
		rmSync(this.path, {force: true});
		return true;
	}

	private read(): State {
		if (!existsSync(this.path)) return {version: 2, quotas: {}, cooldowns: {}};
		try {
			const raw = JSON.parse(readFileSync(this.path, 'utf8')) as Record<string, unknown>;
			if (raw.version === 2) {
				return {
					version: 2,
					quotas: (raw.quotas ?? {}) as Record<string, Entry>,
					cooldowns: (raw.cooldowns ?? {}) as Record<string, number>,
				};
			}
			// A version-1 file is a flat map of quota entries.
			return {version: 2, quotas: raw as Record<string, Entry>, cooldowns: {}};
		} catch {
			// A corrupt counter is worth less than a fresh one.
			return {version: 2, quotas: {}, cooldowns: {}};
		}
	}

	/** Atomic write: a temp file plus rename, so a crash never truncates the file. */
	private write(state: State): void {
		const now = this.now();
		for (const [name, until] of Object.entries(state.cooldowns)) {
			if (until <= now) delete state.cooldowns[name];
		}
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
	/** Whether the engine's window is spent, without spending a unit. */
	spent(engine: Engine): {spent: boolean; retryAfterMs: number};
	/** Persist a `Retry-After` park, so it survives a restart. */
	park(engine: Engine, ms: number): void;
	/** How long the engine is still parked, in ms; 0 when it is free. */
	parkedUntil(engine: Engine): number;
}

/**
 * Bind a store to a search: an engine's quota comes from the config override
 * (`quota` by engine name), else the recipe. Engines without a quota pass
 * through untouched. `quotaEnabled: false` skips the counter and the 429
 * exhaust, but keeps the persisted cooldown: a park is useful on its own.
 * `cooldownEnabled: false` turns the persisted park off independently.
 */
export type QuotaGateOptions = {
	quotaEnabled?: boolean;
	cooldownEnabled?: boolean;
};

export function quotaGate(
	store: QuotaStore | undefined,
	overrides: Record<string, Quota> = {},
	options: QuotaGateOptions = {},
): QuotaGate | undefined {
	if (!store) return undefined;
	const quotaEnabled = options.quotaEnabled ?? true;
	const cooldownEnabled = options.cooldownEnabled ?? true;
	// One file read per search; `park` keeps the snapshot current.
	const parked = cooldownEnabled ? store.parked() : {};
	return {
		reserve(engine) {
			if (!quotaEnabled) return {ok: true, remaining: Number.POSITIVE_INFINITY, retryAfterMs: 0};
			const quota = overrides[engine.name] ?? engine.quota;
			return quota
				? store.reserve(engine.name, quota)
				: {ok: true, remaining: Number.POSITIVE_INFINITY, retryAfterMs: 0};
		},
		exhaust(engine) {
			if (!quotaEnabled) return;
			const quota = overrides[engine.name] ?? engine.quota;
			if (quota) store.exhaust(engine.name, quota);
		},
		spent(engine) {
			if (!quotaEnabled) return {spent: false, retryAfterMs: 0};
			const quota = overrides[engine.name] ?? engine.quota;
			return quota ? store.spent(engine.name, quota) : {spent: false, retryAfterMs: 0};
		},
		park(engine, ms) {
			if (!cooldownEnabled) return;
			store.park(engine.name, ms);
			parked[engine.name] = Math.max(parked[engine.name] ?? 0, ms);
		},
		parkedUntil(engine) {
			return cooldownEnabled ? parked[engine.name] ?? 0 : 0;
		},
	};
}
