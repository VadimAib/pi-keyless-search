import type {SearchResponse} from './types.js';
import type {Page} from './fetch.js';

export type CacheOptions = {
	/** How long a response is reused, in milliseconds. Default 5 minutes. */
	ttlMs?: number;
	/** Maximum entries; the oldest is evicted first. Default 100. */
	max?: number;
};

const DEFAULT_TTL_MS = 5 * 60_000;
const DEFAULT_MAX = 100;

/** A session-local TTL cache: the oldest entry is evicted first. */
class TtlCache<T> {
	private readonly entries = new Map<string, {at: number; value: T}>();

	constructor(
		private readonly ttlMs: number,
		private readonly max: number,
	) {}

	get(key: string): T | undefined {
		const entry = this.entries.get(key);
		if (!entry) return undefined;
		if (Date.now() - entry.at > this.ttlMs) {
			this.entries.delete(key);
			return undefined;
		}
		return entry.value;
	}

	set(key: string, value: T): void {
		this.entries.delete(key); // refresh the recency order
		this.entries.set(key, {at: Date.now(), value});
		while (this.entries.size > this.max) {
			const oldest = this.entries.keys().next();
			if (oldest.done) break;
			this.entries.delete(oldest.value);
		}
	}
}

/**
 * A session-local cache of search responses. Identical queries are answered
 * from memory, so repeating a question does not re-hit per-IP quotas
 * (Mwmbl 1000/month, GitHub 10/minute). Not persisted across sessions.
 */
export class SearchCache {
	private readonly cache: TtlCache<SearchResponse>;

	constructor(options: CacheOptions = {}) {
		this.cache = new TtlCache(options.ttlMs ?? DEFAULT_TTL_MS, options.max ?? DEFAULT_MAX);
	}

	/**
	 * Build the cache key from everything that changes the answer. `category`
	 * and `engines` are mutually exclusive in a call; both are normalised to
	 * `undefined` when absent. The filters are part of the key: a date range
	 * or a page is a different question.
	 */
	static key(
		query: string,
		category: string | undefined,
		engines: string[] | undefined,
		limit: number,
		mode: string | undefined,
		filters: {since?: string; until?: string; page?: number; sort?: string} = {},
		lang?: string,
	): string {
		return JSON.stringify([
			query,
			category ?? '',
			(engines ?? []).join(','),
			limit,
			mode ?? '',
			filters.since ?? '',
			filters.until ?? '',
			filters.page ?? 1,
			filters.sort ?? 'relevance',
			lang ?? '',
		]);
	}

	get(key: string): SearchResponse | undefined {
		return this.cache.get(key);
	}

	set(key: string, response: SearchResponse): void {
		this.cache.set(key, response);
	}
}

/**
 * A session-local cache of fetched pages, keyed by the requested URL and the
 * text cap. A repeated `web_fetch` of the same URL is answered from memory
 * within the TTL instead of re-hitting the network. Not persisted across
 * sessions.
 */
export class FetchCache {
	private readonly cache: TtlCache<Page>;

	constructor(options: CacheOptions = {}) {
		this.cache = new TtlCache(options.ttlMs ?? DEFAULT_TTL_MS, options.max ?? DEFAULT_MAX);
	}

	/** The text cap is part of the key: a page cut at 5 000 chars is not the
	 * answer to a request for 50 000. */
	static key(url: string, maxChars: number): string {
		return `${maxChars}:${url}`;
	}

	get(key: string): Page | undefined {
		return this.cache.get(key);
	}

	set(key: string, page: Page): void {
		this.cache.set(key, page);
	}
}
