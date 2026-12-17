import {runHtmlEngine} from './engine-html.js';
import {runJsonEngine} from './engine-json.js';
import {hasFilters, unsupported} from './filters.js';
import type {Filters} from './filters.js';
import {HttpError} from './http.js';
import {pacer} from './pace.js';
import {firstWords} from './query.js';
import type {QuotaGate} from './quota.js';
import type {Engine, EngineFailure, EngineResult, SearchResponse, SearchResult} from './types.js';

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
	/** A date range, a page, a sort order; see `readFilters`. */
	filters?: Filters;
	/**
	 * ISO 639-1 code (`ru`, `ja`, `zh`); keeps only engines that declare it in
	 * `languages`. Ignored when `engines` is set: an explicit list is the
	 * caller's own selection, and dropping a named engine would be a surprise.
	 */
	lang?: string;
};

/** How many fan-out engines may be in flight at once. */
export const FAN_OUT_CONCURRENCY = 3;

type EngineAnswer = {
	results: EngineResult[];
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
	filters: Filters | undefined,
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
			? runJsonEngine(engine, query, {limit, signal, timeoutMs, filters})
			: runHtmlEngine(engine, query, {limit, signal, timeoutMs, filters}));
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
				return run(engine, shortened, limit, signal, gate, pacing, filters, engine.onTimeout.timeoutMs);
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
 * name. Names that match no engine are returned separately, so the caller can
 * report them instead of dropping them silently.
 */
function pickChain(
	engines: Engine[],
	options: SearchOptions,
): {chain: Engine[]; unknown: string[]} {
	if (options.engines?.length) {
		const byName = new Map(engines.map((engine) => [engine.name, engine]));
		const chain: Engine[] = [];
		const unknown: string[] = [];
		for (const name of options.engines) {
			const engine = byName.get(name);
			if (!engine) {
				if (!unknown.includes(name)) unknown.push(name);
			} else if (!chain.includes(engine)) {
				chain.push(engine);
			}
		}
		return {chain, unknown};
	}
	return {
		chain: engines
			.filter((engine) => !engine.disabled && (!options.category || engine.category === options.category))
			.sort((a, b) => (a.order ?? 100) - (b.order ?? 100) || a.name.localeCompare(b.name)),
		unknown: [],
	};
}

/**
 * Search in `first` mode: try the engines in order and stop at the first
 * answer. A blocked engine, a timeout or a broken recipe is recorded as a
 * failure and the chain moves on. An engine that answers with no results is
 * not a failure: it answered, the answer was empty. When every engine failed
 * the call throws; when at least one answered, the empty answer is returned.
 */
async function searchFirst(
	chain: Engine[],
	unknown: string[],
	query: string,
	limit: number,
	signal: AbortSignal | undefined,
	gate: QuotaGate | undefined,
	pacing: Record<string, number> | undefined,
	filters: Filters,
): Promise<SearchResponse> {
	const failures: EngineFailure[] = unknown.map((name) => ({engine: name, reason: 'no such engine'}));
	let skipped = 0;
	let answered = 0;
	const filtersIgnored: string[] = [];
	for (const engine of chain) {
		signal?.throwIfAborted();
		try {
			const answer = await run(engine, query, limit, signal, gate, pacing, filters);
			skipped += answer.skipped;
			answered++;
			if (unsupported(engine, filters).length > 0) filtersIgnored.push(engine.name);
			if (answer.results.length > 0) {
				return {
					results: answer.results.map((result) => ({...result, engine: engine.name})),
					engines: [engine.name],
					failures,
					skipped,
					filtersIgnored,
				};
			}
		} catch (error) {
			failures.push({engine: engine.name, reason: failureReason(engine, error)});
		}
	}
	if (answered > 0) return {results: [], engines: [], failures, skipped, filtersIgnored};
	throw new Error(
		`every engine failed: ${failures.map((failure) => `${failure.engine} (${failure.reason})`).join('; ')}`,
	);
}

/** Search in `all` mode: run every engine, cap the concurrency, merge. */
async function searchAll(
	chain: Engine[],
	unknown: string[],
	query: string,
	limit: number,
	signal: AbortSignal | undefined,
	gate: QuotaGate | undefined,
	pacing: Record<string, number> | undefined,
	filters: Filters,
): Promise<SearchResponse> {
	const answers: (EngineAnswer | undefined)[] = new Array(chain.length);
	// Indexed by chain position, so the reported order does not depend on which
	// engine answered first.
	const failures: (EngineFailure | undefined)[] = new Array(chain.length);
	let skipped = 0;
	let next = 0;

	const worker = async () => {
		while (next < chain.length) {
			const index = next++;
			const engine = chain[index];
			try {
				const answer = await run(engine, query, limit, signal, gate, pacing, filters);
				answers[index] = answer;
				skipped += answer.skipped;
			} catch (error) {
				failures[index] = {engine: engine.name, reason: failureReason(engine, error)};
			}
		}
	};

	await Promise.all(
		Array.from({length: Math.min(FAN_OUT_CONCURRENCY, chain.length)}, () => worker()),
	);

	const contributing = chain.filter(
		(engine, index) => (answers[index]?.results.length ?? 0) > 0,
	);
	const ordered: EngineFailure[] = [
		...unknown.map((name) => ({engine: name, reason: 'no such engine'})),
		...failures.filter((failure): failure is EngineFailure => failure !== undefined),
	];
	// Only an engine that answered can be said to have ignored a filter.
	const filtersIgnored = chain
		.filter((engine, index) => answers[index] !== undefined && unsupported(engine, filters).length > 0)
		.map((engine) => engine.name);
	if (contributing.length === 0) {
		// An engine that answered with nothing is not a failure: it answered.
		// Only a chain where every engine errored is an error.
		if (answers.some((answer) => answer !== undefined)) {
			return {results: [], engines: [], failures: ordered, skipped, filtersIgnored};
		}
		throw new Error(
			`every engine failed: ${ordered.map((failure) => `${failure.engine} (${failure.reason})`).join('; ')}`,
		);
	}

	return {
		results: mergeRoundRobin(chain, answers, limit),
		engines: contributing.map((engine) => engine.name),
		failures: ordered,
		skipped,
		filtersIgnored,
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
): SearchResult[] {
	const seen = new Set<string>();
	const merged: SearchResult[] = [];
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

/** Lowercased scheme and host, no fragment, no trailing slash. Path and query
 * keep their case: they can be case-sensitive. The port is part of the host:
 * `example.com:8080` and `example.com` are different origins. */
function normalizeUrl(raw: string): string {
	try {
		const url = new URL(raw);
		return `${url.protocol}//${url.host}${url.pathname.replace(/\/$/, '')}${url.search}`;
	} catch {
		return raw;
	}
}

export async function search(
	engines: Engine[],
	query: string,
	options: SearchOptions = {},
): Promise<SearchResponse> {
	const requested = options.limit ?? 10;
	const limit = Number.isFinite(requested) ? Math.max(1, Math.trunc(requested)) : 10;
	let {chain, unknown} = pickChain(engines, options);

	if (chain.length === 0) {
		throw new Error(
			options.engines?.length
				? `no such engine: ${options.engines.join(', ')}`
				: `no engines in category "${options.category}"`,
		);
	}

	// A language is a chain selector, not a per-engine filter: an engine that
	// does not declare the language is not asked at all, rather than asked and
	// reported in filtersIgnored.
	const lang = options.lang?.toLowerCase();
	if (lang !== undefined && !/^[a-z]{2,3}$/.test(lang)) {
		throw new Error(`lang must be a two- or three-letter code, got ${JSON.stringify(options.lang)}`);
	}
	if (lang && !options.engines?.length) {
		chain = chain.filter((engine) => engine.languages?.includes(lang));
		if (chain.length === 0) {
			const declared = new Set<string>();
			for (const engine of pickChain(engines, options).chain) {
				for (const code of engine.languages ?? []) declared.add(code);
			}
			throw new Error(
				`no engine in ${options.category ? `category "${options.category}"` : 'the chain'} declares language "${lang}"; declared: ${[...declared].sort().join(', ') || 'none'}`,
			);
		}
	}

	const filters = options.filters ?? {};
	// A filter no engine in the chain can honour would answer a different
	// question than the one asked: say so instead of returning unfiltered hits.
	if (hasFilters(filters) && chain.every((engine) => unsupported(engine, filters).length > 0)) {
		const asked = [
			filters.since ? `since ${filters.since}` : '',
			filters.until ? `until ${filters.until}` : '',
			filters.sort === 'date' ? 'sort date' : '',
		]
			.filter(Boolean)
			.join(', ');
		throw new Error(
			`no engine in the chain supports ${asked} (${chain.map((engine) => engine.name).join(', ')}); drop the filter or name an engine that supports it`,
		);
	}

	const mode = options.mode ?? (options.engines?.length ? 'first' : 'all');
	return mode === 'first'
		? searchFirst(chain, unknown, query, limit, options.signal, options.quota, options.pacing, filters)
		: searchAll(chain, unknown, query, limit, options.signal, options.quota, options.pacing, filters);
}
