import {runHtmlEngine} from './engine-html.js';
import {runJsonEngine} from './engine-json.js';
import {runXmlEngine} from './engine-xml.js';
import {hasFilters, unsupported} from './filters.js';
import type {Filters} from './filters.js';
import {HttpError} from './http.js';
import {Pacer, pacer} from './pace.js';
import {firstWords} from './query.js';
import type {QuotaGate} from './quota.js';
import {unwrapRedirect} from './unwrap.js';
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

/**
 * A blocked answer that names no retry delay (a 202 challenge, a bare 403)
 * still means "back off": without a park the next call re-hits the same limit.
 */
export const DEFAULT_BLOCKED_BACKOFF_MS = 30_000;

type EngineAnswer = {
	results: EngineResult[];
	skipped: number;
	unwrapped: number;
};

/**
 * The pacer and the cooldown key: the recipe's `paceGroup`, else the host of
 * its URL. Variants of one site (`duckduckgo`, `duckduckgo-de`) share a budget,
 * so a park on one protects the others.
 */
function paceKey(engine: Engine): string {
	if (engine.paceGroup) return engine.paceGroup;
	try {
		return new URL(engine.url).hostname;
	} catch {
		return engine.name;
	}
}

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
 * Run one engine, after the pacer allows it. A blocked answer parks the engine
 * — for its `Retry-After` when it names one, else `blockedBackoffMs` (default
 * 30 s) — in the session pacer and in the persisted store, so a restart does
 * not immediately re-hit it and the next call fails fast instead of spending
 * another request on the same limit. A 429 spends the engine's persisted quota
 * window outright. A timeout on a recipe with `onTimeout` retries once with a
 * shorter query, so a slow engine cannot hold a fan-out slot for the whole
 * budget.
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
	const key = paceKey(engine);
	const parked = gate?.parkedUntil(engine) ?? 0;
	if (parked > 0) pacer.cooldown(key, parked);
	const delay = pacer.delay(key);
	if (delay > Pacer.MAX_WAIT_MS) {
		// A spent quota is the durable fact (hours); a park is minutes. Report the
		// quota first, and do not spend a unit on a call that will not go out.
		const spent = gate?.spent(engine);
		if (spent?.spent) throw new QuotaExhaustedError(engine.name, spent.retryAfterMs);
		throw new Error(`rate limited: ${engine.name} may be called again in ${Math.ceil(delay / 1000)} s`);
	}
	const reservation = gate?.reserve(engine);
	if (reservation && !reservation.ok) {
		throw new QuotaExhaustedError(engine.name, reservation.retryAfterMs);
	}
	await pacer.wait(key, pacing?.[engine.name] ?? engine.minIntervalMs ?? 0, signal);
	try {
		const answer = await (engine.kind === 'json'
			? runJsonEngine(engine, query, {limit, signal, timeoutMs, filters})
			: engine.kind === 'xml'
				? runXmlEngine(engine, query, {limit, signal, timeoutMs, filters})
				: runHtmlEngine(engine, query, {limit, signal, timeoutMs, filters}));
		return unwrapAnswer(answer);
	} catch (error) {
		if (error instanceof HttpError && error.kind === 'blocked') {
			// A 202 challenge carries no Retry-After; park anyway, or the next
			// call spends another request on the same limit.
			const backoff = error.retryAfterMs ?? engine.blockedBackoffMs ?? DEFAULT_BLOCKED_BACKOFF_MS;
			if (backoff > 0) {
				pacer.cooldown(key, backoff);
				gate?.park(engine, backoff);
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

/** Decode engine redirectors (`duckduckgo.com/l/?uddg=…`) and count them. */
function unwrapAnswer(answer: {results: EngineResult[]; skipped: number}): EngineAnswer {
	let unwrapped = 0;
	const results = answer.results.map((result) => {
		const url = unwrapRedirect(result.url);
		if (url === result.url) return result;
		unwrapped++;
		return {...result, url};
	});
	return {results, skipped: answer.skipped, unwrapped};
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
 *
 * A language-specific engine (`duckduckgo-de`, `qiita-com`, `wikipedia-ru`) is
 * not part of the default chain: five DuckDuckGo variants on one host in every
 * `web` search is a rate-limit storm, and German results in an English query
 * are noise. It is reached through `lang` or an explicit `engines` list.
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
	const lang = options.lang?.toLowerCase();
	return {
		chain: engines
			.filter((engine) => !engine.disabled && (!options.category || engine.category === options.category))
			.filter((engine) =>
				lang ? engine.languages?.includes(lang) : inDefaultChain(engine),
			)
			.sort(byOrder),
		unknown: [],
	};
}

/** An engine is in the default chain when it declares English or no language. */
function inDefaultChain(engine: Engine): boolean {
	return !engine.languages?.length || engine.languages.includes('en');
}

/**
 * The engines a search would run, without running them: for hints and
 * diagnostics that must describe the real chain, not every enabled engine.
 */
export function chainFor(engines: Engine[], options: SearchOptions): Engine[] {
	return pickChain(engines, options).chain;
}

function byOrder(a: Engine, b: Engine): number {
	return (a.order ?? 100) - (b.order ?? 100) || a.name.localeCompare(b.name);
}

/**
 * The error for a chain where nothing answered. When every failure is a block
 * or a spent quota, say what that means and name a way out, instead of leaving
 * a bare `blocked` in front of the caller.
 */
function allFailed(failures: EngineFailure[]): Error {
	const list = failures.map((failure) => `${failure.engine} (${failure.reason})`).join('; ');
	const blocked = failures.every((failure) =>
		/^(blocked|rate limited|quota exhausted)/.test(failure.reason),
	);
	const hint = blocked
		? '. Every engine was blocked or rate limited; retry later, or try another category (reference, code) or an explicit engine such as wiby'
		: '';
	return new Error(`every engine failed: ${list}${hint}`);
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
	let unwrapped = 0;
	let answered = 0;
	const filtersIgnored: string[] = [];
	for (const engine of chain) {
		signal?.throwIfAborted();
		try {
			const answer = await run(engine, query, limit, signal, gate, pacing, filters);
			skipped += answer.skipped;
			unwrapped += answer.unwrapped;
			answered++;
			if (unsupported(engine, filters).length > 0) filtersIgnored.push(engine.name);
			if (answer.results.length > 0) {
				return {
					results: answer.results.map((result) => ({...result, engine: engine.name})),
					engines: [engine.name],
					failures,
					skipped,
					unwrapped,
					filtersIgnored,
				};
			}
		} catch (error) {
			failures.push({engine: engine.name, reason: failureReason(engine, error)});
		}
	}
	if (answered > 0) return {results: [], engines: [], failures, skipped, unwrapped, filtersIgnored};
	throw allFailed(failures);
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
	let unwrapped = 0;
	let next = 0;

	const worker = async () => {
		while (next < chain.length) {
			const index = next++;
			const engine = chain[index];
			try {
				const answer = await run(engine, query, limit, signal, gate, pacing, filters);
				answers[index] = answer;
				skipped += answer.skipped;
				unwrapped += answer.unwrapped;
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
			return {results: [], engines: [], failures: ordered, skipped, unwrapped, filtersIgnored};
		}
		throw allFailed(ordered);
	}

	return {
		results: mergeRoundRobin(chain, answers, limit),
		engines: contributing.map((engine) => engine.name),
		failures: ordered,
		skipped,
		unwrapped,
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

	// A language is a chain selector, not a per-engine filter: an engine that
	// does not declare the language is not asked at all, rather than asked and
	// reported in filtersIgnored. Validate it before the chain is picked, since
	// the pick uses it.
	const lang = options.lang?.toLowerCase();
	if (lang !== undefined && !/^[a-z]{2,3}$/.test(lang)) {
		throw new Error(`lang must be a two- or three-letter code, got ${JSON.stringify(options.lang)}`);
	}
	const {chain, unknown} = pickChain(engines, options);

	if (chain.length === 0) {
		if (options.engines?.length) throw new Error(`no such engine: ${options.engines.join(', ')}`);
		if (lang) {
			const declared = new Set<string>();
			for (const engine of engines) {
				if (engine.disabled) continue;
				if (options.category && engine.category !== options.category) continue;
				for (const code of engine.languages ?? []) declared.add(code);
			}
			throw new Error(
				`no engine in ${options.category ? `category "${options.category}"` : 'the chain'} declares language "${lang}"; declared: ${[...declared].sort().join(', ') || 'none'}`,
			);
		}
		throw new Error(`no engines in category "${options.category}"`);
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
