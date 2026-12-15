/** A field of a result: a JSON path, or a CSS selector with an optional attribute. */
export type FieldSpec = {
	/** JSON: slash-separated path into the item object, e.g. `package/name`. */
	path?: string;
	/** HTML: CSS selector relative to the result item. */
	selector?: string;
	/** HTML: attribute to read instead of the visible text (`href`, `src`, ...). */
	attr?: string;
	/** When true, a missing or empty field causes the item to be skipped and counted. */
	required?: boolean;
};

export type EngineBase = {
	name: string;
	/** `web`, `academic`, `code`, `reference`, `news`, `media`. */
	category: string;
	/** Try-before position inside a category; default 100, ties broken by name. */
	order?: number;
	/** URL template; `{query}` is replaced by the URL-encoded query. */
	url: string;
	method?: 'GET' | 'POST';
	/** Request body for POST; `{query}` is replaced. */
	body?: string;
	headers?: Record<string, string>;
	/** Maximum results this engine returns. */
	limit?: number;
	/** Per-query budget in milliseconds. */
	timeoutMs?: number;
	/**
	 * On a timeout, retry once with a shorter query: the first `words` words
	 * (always fewer than the original), under `timeoutMs`. For engines that
	 * are slow on long queries, e.g. Europe PMC.
	 */
	onTimeout?: {words: number; timeoutMs: number};
	/**
	 * How the query fills the URL template. `text` (default) substitutes
	 * `{query}`; `tags` substitutes `{tags}` with repeated `tag=` parameters
	 * (1–3 key terms), for tag-based APIs such as dev.to.
	 */
	queryStyle?: 'text' | 'tags';
	/** Minimum spacing between requests to this engine, in milliseconds. */
	minIntervalMs?: number;
	/**
	 * A per-IP budget that persists across sessions: one reservation is taken
	 * before each request, and a 429 exhausts the whole window. Stored in the
	 * quota file (see `quotaPath`).
	 */
	quota?: {limit: number; window: 'day' | 'month'};
	/** Present but off by default. */
	disabled?: boolean;
	/** Prepend to a relative `url` field. */
	urlPrefix?: string;
	/**
	 * URL template built from item fields, e.g. `https://doi.org/{doi}`.
	 * When set, the URL is rendered from the item instead of `urlPrefix + url field`.
	 * Placeholders `{field}` are replaced with the item's top-level field value.
	 */
	urlTemplate?: string;
	fields: {
		title: FieldSpec;
		url: FieldSpec;
		snippet?: FieldSpec;
	};
};

export type JsonEngine = EngineBase & {
	kind: 'json';
	/** Slash-separated path to the array of results, e.g. `message/items`. */
	results: string;
	/** Prepend to a relative `url` field. */
	urlPrefix?: string;
};

export type HtmlEngine = EngineBase & {
	kind: 'html';
	/** CSS selector for one result. */
	item: string;
	/** Selector that means the results are rendered. */
	ready?: string;
	/** Selector that means the site found nothing. */
	empty?: string;
	/** Selectors that mean a challenge or block page. */
	blocked?: string[];
};

export type Engine = JsonEngine | HtmlEngine;

/** One hit as an engine returns it, before the chain names the engine. */
export type EngineResult = {
	title: string;
	url: string;
	snippet?: string;
};

export type SearchResult = EngineResult & {
	/** The engine that produced this result (attached by the chain). */
	engine: string;
};

export type EngineFailure = {
	engine: string;
	reason: string;
};

export type SearchResponse = {
	results: SearchResult[];
	/** Every engine that contributed results, in chain order. */
	engines: string[];
	failures: EngineFailure[];
	/** Items skipped because a required field was missing (summed across engines). */
	skipped: number;
};
