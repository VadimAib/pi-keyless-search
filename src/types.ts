/** A field of a result: a JSON path, or a CSS selector with an optional attribute. */
export type FieldSpec = {
	/** JSON: slash-separated path into the item object, e.g. `package/name`. */
	path?: string;
	/** HTML: CSS selector relative to the result item. */
	selector?: string;
	/** HTML: attribute to read instead of the visible text (`href`, `src`, ...). */
	attr?: string;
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
	/** Present but off by default. */
	disabled?: boolean;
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

export type SearchResult = {
	title: string;
	url: string;
	snippet?: string;
	/** The engine that produced this result (attached by the chain). */
	engine?: string;
};

export type EngineFailure = {
	engine: string;
	reason: string;
};

export type SearchResponse = {
	results: SearchResult[];
	/** Every engine that contributed results, in the order they answered. */
	engines: string[];
	failures: EngineFailure[];
};
