import type {SearchResponse} from './types.js';
import type {Page} from './fetch.js';

export type CacheOptions = {
	/** How long a response is reused, in milliseconds. Default 5 minutes. */
	ttlMs?: number;
	/** Maximum entries; the oldest is evicted first. Default 100. */
	max?: number;
};

/**
 * A session-local cache of search responses. Identical queries are answered
 * from memory, so repeating a question does not re-hit per-IP quotas
 * (Mwmbl 1000/month, GitHub 10/minute). Not persisted across sessions.
 */
export class SearchCache {
	private static readonly DEFAULT_TTL_MS = 5 * 60_000;
	private static readonly DEFAULT_MAX = 100;
	private readonly entries = new Map<string, {at: number; response: SearchResponse}>();

	constructor(private readonly options: CacheOptions = {}) {}

	/**
	 * Build the cache key from everything that changes the answer. `category`
	 * and `engines` are mutually exclusive in a call; both are normalised to
	 * `undefined` when absent.
	 */
	static key(
		query: string,
		category: string | undefined,
		engines: string[] | undefined,
		limit: number,
		mode: string | undefined,
	): string {
		return JSON.stringify([query, category ?? '', (engines ?? []).join(','), limit, mode ?? '']);
	}

	/** The stored response, or `undefined` when absent or older than the TTL. */
	get(key: string): SearchResponse | undefined {
		const entry = this.entries.get(key);
		if (!entry) return undefined;
		if (Date.now() - entry.at > this.ttlMs()) {
			this.entries.delete(key);
			return undefined;
		}
		return entry.response;
	}

	set(key: string, response: SearchResponse): void {
		this.entries.delete(key); // refresh the recency order
		this.entries.set(key, {at: Date.now(), response});
		while (this.entries.size > this.max()) {
			const oldest = this.entries.keys().next();
			if (oldest.done) break;
			this.entries.delete(oldest.value);
		}
	}

	private ttlMs(): number {
		return this.options.ttlMs ?? SearchCache.DEFAULT_TTL_MS;
	}

	private max(): number {
		return this.options.max ?? SearchCache.DEFAULT_MAX;
	}
}

/**
 * A session-local cache of fetched pages, keyed by the requested URL. A
 * repeated `web_fetch` of the same URL is answered from memory within the
 * TTL instead of re-hitting the network. Not persisted across sessions.
 */
export class FetchCache {
	private static readonly DEFAULT_TTL_MS = 5 * 60_000;
	private static readonly DEFAULT_MAX = 100;
	private readonly entries = new Map<string, {at: number; page: Page}>();

	constructor(private readonly options: CacheOptions = {}) {}

	get(url: string): Page | undefined {
		const entry = this.entries.get(url);
		if (!entry) return undefined;
		if (Date.now() - entry.at > this.ttlMs()) {
			this.entries.delete(url);
			return undefined;
		}
		return entry.page;
	}

	set(url: string, page: Page): void {
		this.entries.delete(url); // refresh the recency order
		this.entries.set(url, {at: Date.now(), page});
		while (this.entries.size > this.max()) {
			const oldest = this.entries.keys().next();
			if (oldest.done) break;
			this.entries.delete(oldest.value);
		}
	}

	private ttlMs(): number {
		return this.options.ttlMs ?? FetchCache.DEFAULT_TTL_MS;
	}

	private max(): number {
		return this.options.max ?? FetchCache.DEFAULT_MAX;
	}
}
