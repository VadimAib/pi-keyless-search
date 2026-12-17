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

/**
 * How an engine takes a date range.
 *
 * `param` + `value` is a URL parameter: `value` is a template with `{value}`
 * (the date as given, `YYYY-MM-DD`) or `{unix}` (the same day as unix
 * seconds). Values that share a `param` are comma-joined, because Crossref
 * (`filter=from-pub-date:X,until-pub-date:Y`) and HN
 * (`numericFilters=created_at_i>X,created_at_i<Y`) reject a repeated parameter
 * with 400.
 *
 * `query` is a suffix appended to the search text instead, for engines that
 * take the range inside `q=` (GitHub `pushed:`, Zenodo `publication_date:`).
 */
export type DateFilter = {param?: string; value?: string; query?: string};

/**
 * How an engine pages. `{page}` is the 1-based page number, or — with
 * `pageOffset` — the item offset `(page - 1) * limit`, for APIs that take
 * `offset`/`from`/`skip` instead of a page number. `pageStart` is the number
 * the first page carries (0 for Algolia).
 */
export type Paging = {pageStart?: number; pageOffset?: boolean};

export type EngineBase = {
	name: string;
	/** `web`, `academic`, `code`, `reference`, `news`, `media`. */
	category: string;
	/** Try-before position inside a category; default 100, ties broken by name. */
	order?: number;
	/**
	 * URL template. `{query}` is replaced by the URL-encoded query, `{limit}`
	 * by the page size, and `{page}` by the page number. A date range is not a
	 * placeholder: it is declared as `dateFilter` and appended by `filters.ts`.
	 */
	url: string;
	method?: 'GET' | 'POST';
	/** Request body for POST; `{query}` is replaced. */
	body?: string;
	headers?: Record<string, string>;
	/**
	 * Hard cap on the page size this engine is asked for; the call's `limit`
	 * wins when it is smaller. Set it to the API's own maximum (GitHub 100,
	 * StackExchange 100) so a larger `limit` is not silently cut.
	 */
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
	 * Pacing and cooldown key. Default: the host of `url`, so variants of one
	 * site (`duckduckgo`, `duckduckgo-de`) share one budget instead of each
	 * getting its own and firing five requests in a second.
	 */
	paceGroup?: string;
	/**
	 * How long a blocked answer without `Retry-After` parks the engine, in
	 * milliseconds. Default 30 000; `0` disables the park. A 202 challenge
	 * carries no delay, and without a park the next call re-hits the same limit.
	 */
	blockedBackoffMs?: number;
	/** How the engine takes a date range; absent means it takes none. */
	dateFilter?: {since?: DateFilter; until?: DateFilter};
	/** How the engine pages; absent means it takes no page parameter. */
	paging?: Paging;
	/**
	 * How the engine sorts by date (newest first); `relevance` is the default
	 * and needs no entry. Two shapes, mutually exclusive: `date` is a URL
	 * fragment appended to the engine's `url`, e.g. `sort=published&order=desc`;
	 * `dateUrl` is a full URL template used in place of `url`, for engines
	 * where date sorting is a separate endpoint (HN Algolia `search_by_date`).
	 */
	sort?: {date?: string; dateUrl?: string};
	/**
	 * A per-IP budget that persists across sessions: one reservation is taken
	 * before each request, and a 429 exhausts the whole window. Stored in the
	 * quota file (see `quotaPath`).
	 */
	quota?: {limit: number; window: 'day' | 'month'};
	/**
	 * Languages the engine's index covers, e.g. `["en"]`, `["ru", "en"]`,
	 * `["ja"]`. Absent = language coverage unknown. Used to hint the user
	 * when a query's language matches no engine in the chain.
	 */
	languages?: string[];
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
		/** Publication date, when the engine returns one; shown next to the title. */
		published?: FieldSpec;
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

/**
 * An XML feed (Atom, RSS). `results` is a slash path to the repeated element
 * (`entry`, `channel/item`); a field path is a slash path inside one item, and
 * a trailing `@name` reads an attribute instead of the text (`link/@href`).
 */
export type XmlEngine = EngineBase & {
	kind: 'xml';
	/** Slash-separated path to the repeated element, e.g. `entry`. */
	results: string;
};

export type Engine = JsonEngine | HtmlEngine | XmlEngine;

/** One hit as an engine returns it, before the chain names the engine. */
export type EngineResult = {
	title: string;
	url: string;
	snippet?: string;
	/** Publication date as the engine gives it; rendered as-is (trimmed). */
	published?: string;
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
	/** Result URLs decoded out of an engine's own redirector (DuckDuckGo `uddg`). */
	unwrapped: number;
	/** Engines that answered but do not support the requested date range or sort. */
	filtersIgnored: string[];
};
