import {runHtmlEngine} from './engine-html.js';
import {runJsonEngine} from './engine-json.js';
import {HttpError} from './http.js';
import {pacer} from './pace.js';
import {firstWords} from './query.js';
import type {QuotaGate} from './quota.js';
import type {Engine, EngineFailure, SearchResponse} from './types.js';

export type SearchOptions = {
	/** Restrict the chain to one category (`web`, `academic`, `code`, ...). */
	category?: string;
	/** Explicit engine names, in order; overrides `category`. */
	engines?: string[];
	limit?: number;
	/**
	 * `all`: query every engine in the chain and merge the answers. `first`:
	 * stop at the first answer. Default: `all` for a category, `first` for an
	 * explicit engine list.
	 */
	mode?: 'first' | 'all';
	signal?: AbortSignal;
	/** Persisted per-engine quotas; when absent, no quota is checked. */
	quota?: QuotaGate;
	/** Per-engine minIntervalMs overrides by recipe name; win over the recipe field. */
	pacing?: Record<string, number>;
};

/** How many fan-out engines may be in flight at once. */
export const FAN_OUT_CONCURRENCY = 3;

type EngineAnswer = {
	results: {title: string; url: string; snippet?: string}[];
	skipped: number;
};

/** A persisted quota is spent for its whole window; no request goes out. */
export class QuotaExhaustedError extends Error {
	constructor(_name: string, retryAfterMs: number) {
		super(`quota exhausted, resets in ${human(retryAfterMs)}`);
		this.name = 'QuotaExhaustedError';
	}
}

function human(ms: number): string {
	if (ms <= 0) return 'soon';
	const hours = Math.ceil(ms / 3_600_000);
	return hours < 48 ? `${hours} h` : `${Math.ceil(hours / 24)} days`;
}

/**
 * Run one engine, after the pacer allows it. A blocked answer that names a
 * retry delay parks the engine for that long — in the session pacer and in the
 * persisted store, so a restart does not immediately re-hit it — and the next
 * call fails fast instead of spending another request on the same quota. A 429
 * spends the engine's persisted quota window outright. A timeout on a recipe
 * with `onTimeout` retries once with a shorter query, so a slow engine cannot
 * hold a fan-out slot for the whole budget.
 */
async function run(
	engine: Engine,
	query: string,
	limit: number,
	signal: AbortSignal | undefined,
	gate: QuotaGate | undefined,
	pacing: Record<string, number> | undefined,
	timeoutMs?: number,
) {
	const parked = gate?.parkedUntil(engine) ?? 0;
	if (parked > 0) pacer.cooldown(engine.name, parked);
	await pacer.wait(engine.name, pacing?.[engine.name] ?? engine.minIntervalMs ?? 0, signal);
	const reservation = gate?.reserve(engine);
	if (reservation && !reservation.ok) {
		throw new QuotaExhaustedError(engine.name, reservation.retryAfterMs);
	}
	try {
		return await (engine.kind === 'json'
			? runJsonEngine(engine, query, {limit, signal, timeoutMs})
			: runHtmlEngine(engine, query, {limit, signal, timeoutMs}));
	} catch (error) {
		if (error instanceof HttpError && error.kind === 'blocked') {
			if (error.retryAfterMs) {
				pacer.cooldown(engine.name, error.retryAfterMs);
				gate?.park(engine, error.retryAfterMs);
			}
			if (error.status === 429) gate?.exhaust(engine);
		}
		if (error instanceof HttpError && error.kind === 'timeout' && engine.onTimeout) {
			const shortened = firstWords(query, engine.onTimeout.words);
			if (shortened !== undefined) {
				return run(engine, shortened, limit, signal, gate, pacing, engine.onTimeout.timeoutMs);
			}
		}
		throw error;
	}
}

function failureReason(engine: Engine, error: unknown): string {
	if (error instanceof QuotaExhaustedError) return error.message;
	return error instanceof HttpError
		? `${error.kind}: ${error.message}`
		: `${engine.name}: ${(error as Error).message}`;
}

/**
 * Pick the chain: an explicit engine list keeps the caller's order; a
 * category runs its enabled engines by `order` (default 100), ties broken by
 * name.
 */
function pickChain(engines: Engine[], options: SearchOptions): Engine[] {
	if (options.engines?.length) {
		return options.engines
			.map((name) => engines.find((engine) => engine.name === name))
			.filter((engine): engine is Engine => engine !== undefined);
	}
	return engines
		.filter((engine) => !engine.disabled && (!options.category || engine.category === options.category))
		.sort((a, b) => (a.order ?? 100) - (b.order ?? 100) || a.name.localeCompare(b.name));
}

/**
 * Search in `first` mode: try the engines in order and stop at the first
 * answer. A blocked engine, a timeout or a broken recipe is recorded as a
 * failure and the chain moves on; an engine that answers with no results is a
 * failure too, since the caller asked for results.
 */
async function searchFirst(
	chain: Engine[],
	query: string,
	limit: number,
	signal: AbortSignal | undefined,
	gate: QuotaGate | undefined,
	pacing: Record<string, number> | undefined,
): Promise<SearchResponse> {
	const failures: EngineFailure[] = [];
	let skipped = 0;
	for (const engine of chain) {
		signal?.throwIfAborted();
		try {
			const answer = await run(engine, query, limit, signal, gate, pacing);
			skipped += answer.skipped;
			if (answer.results.length > 0) {
				return {
					results: answer.results.map((result) => ({...result, engine: engine.name})),
					engines: [engine.name],
					failures,
					skipped,
				};
			}
			failures.push({engine: engine.name, reason: 'no results'});
		} catch (error) {
			failures.push({engine: engine.name, reason: failureReason(engine, error)});
		}
	}
	throw new Error(
		`every engine failed: ${failures.map((failure) => `${failure.engine} (${failure.reason})`).join('; ')}`,
	);
}

/** Search in `all` mode: run every engine, cap the concurrency, merge. */
async function searchAll(
	chain: Engine[],
	query: string,
	limit: number,
	signal: AbortSignal | undefined,
	gate: QuotaGate | undefined,
	pacing: Record<string, number> | undefined,
): Promise<SearchResponse> {
	const answers: (EngineAnswer | undefined)[] = new Array(chain.length);
	const failures: EngineFailure[] = [];
	let skipped = 0;
	let next = 0;

	const worker = async () => {
		while (next < chain.length) {
			const index = next++;
			const engine = chain[index];
			try {
				const answer = await run(engine, query, limit, signal, gate, pacing);
				answers[index] = answer;
				skipped += answer.skipped;
			} catch (error) {
				failures.push({engine: engine.name, reason: failureReason(engine, error)});
			}
		}
	};

	await Promise.all(
		Array.from({length: Math.min(FAN_OUT_CONCURRENCY, chain.length)}, () => worker()),
	);

	const contributing = chain.filter(
		(engine, index) => (answers[index]?.results.length ?? 0) > 0,
	);
	// An engine that answered with nothing is a failure too: the caller asked
	// for results. (Errored engines already have a failure entry.)
	for (let index = 0; index < chain.length; index++) {
		const answer = answers[index];
		if (answer !== undefined && answer.results.length === 0) {
			failures.push({engine: chain[index].name, reason: 'no results'});
		}
	}
	if (contributing.length === 0) {
		throw new Error(
			`every engine failed: ${failures.map((failure) => `${failure.engine} (${failure.reason})`).join('; ')}`,
		);
	}

	return {
		results: mergeRoundRobin(chain, answers, limit),
		engines: contributing.map((engine) => engine.name),
		failures,
		skipped,
	};
}

/**
 * Merge per-engine answers round-robin by rank: the first result of each
 * engine, then the second, and so on. A result whose normalised URL was
 * already taken is dropped.
 */
function mergeRoundRobin(
	chain: Engine[],
	answers: (EngineAnswer | undefined)[],
	limit: number,
): {title: string; url: string; snippet?: string; engine: string}[] {
	const seen = new Set<string>();
	const merged: {title: string; url: string; snippet?: string; engine: string}[] = [];
	for (let rank = 0; ; rank++) {
		let took = false;
		for (let index = 0; index < chain.length; index++) {
			const result = answers[index]?.results?.[rank];
			if (!result) continue;
			const key = normalizeUrl(result.url);
			if (seen.has(key)) continue;
			seen.add(key);
			merged.push({...result, engine: chain[index].name});
			took = true;
			if (merged.length >= limit) return merged;
		}
		if (!took) break;
	}
	return merged;
}

/** Lowercased scheme and host, no fragment, no trailing slash. */
function normalizeUrl(raw: string): string {
	try {
		const url = new URL(raw);
		return `${url.protocol}//${url.hostname}${url.pathname.replace(/\/$/, '')}${url.search}`.toLowerCase();
	} catch {
		return raw;
	}
}

export async function search(
	engines: Engine[],
	query: string,
	options: SearchOptions = {},
): Promise<SearchResponse> {
	const limit = options.limit ?? 10;
	const chain = pickChain(engines, options);

	if (chain.length === 0) {
		throw new Error(
			options.engines?.length
				? `no such engine: ${options.engines.join(', ')}`
				: `no engines in category "${options.category}"`,
		);
	}

	const mode = options.mode ?? (options.engines?.length ? 'first' : 'all');
	return mode === 'first'
		? searchFirst(chain, query, limit, options.signal, options.quota, options.pacing)
		: searchAll(chain, query, limit, options.signal, options.quota, options.pacing);
}
