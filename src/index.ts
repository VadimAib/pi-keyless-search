import {FetchCache, SearchCache} from './cache.js';
import {search} from './chain.js';
import {loadConfig} from './config.js';
import type {Config} from './config.js';
import {fetchPage} from './fetch.js';
import {QuotaStore, quotaGate, quotaPath} from './quota.js';
import {loadEngines} from './recipes.js';
import type {SearchResponse} from './types.js';

/**
 * The slice of pi's extension API this extension uses. Declared locally so the
 * package has no dependency on the host: pi passes the API to the default
 * export, and tool parameters are plain JSON Schema.
 */
type ToolDefinition = {
	name: string;
	label?: string;
	description: string;
	promptSnippet?: string;
	promptGuidelines?: string[];
	parameters: Record<string, unknown>;
	execute: (
		toolCallId: string,
		params: Record<string, unknown>,
		signal?: AbortSignal,
	) => Promise<{content: {type: 'text'; text: string}[]; details?: Record<string, unknown>}>;
};

type ExtensionAPI = {
	registerTool(definition: ToolDefinition): void;
};

const SEARCH_PARAMETERS = {
	type: 'object',
	properties: {
		query: {type: 'string', description: 'Search query'},
		category: {
			type: 'string',
			description: 'web (default), academic, code, reference, news or media',
		},
		engines: {
			type: 'array',
			items: {type: 'string'},
			description: 'Explicit engine names, in order; overrides category',
		},
		limit: {type: 'number', description: 'Maximum results (default 10)'},
		mode: {
			type: 'string',
			enum: ['all', 'first'],
			description:
				'"all" (default for a category) queries every enabled engine and merges; "first" (default for an explicit engine list) stops at the first answer',
		},
	},
	required: ['query'],
} as const;

const FETCH_PARAMETERS = {
	type: 'object',
	properties: {
		url: {type: 'string', description: 'The page to fetch'},
	},
	required: ['url'],
} as const;

function text(value: string, details?: Record<string, unknown>) {
	return {content: [{type: 'text' as const, text: value}], ...(details ? {details} : {})};
}

/**
 * Session-local: one quota store per resolved file. The default file path
 * comes from `quotaPath` (`PI_WEBSEARCH_STATE`, `%LOCALAPPDATA%`, `~/.cache`);
 * `quotaFile` in the config points elsewhere.
 */
let sharedQuota: QuotaStore | undefined;
let sharedQuotaPath: string | undefined;
function storeFor(config: Config): QuotaStore | undefined {
	if (config.quotaEnabled !== true) return undefined;
	const path = config.quotaFile ?? quotaPath();
	if (!sharedQuota || sharedQuotaPath !== path) {
		sharedQuota = new QuotaStore(path);
		sharedQuotaPath = path;
	}
	return sharedQuota;
}

/** Session-local: one cache per TTL/size pair; recreated when the config changes. */
let sharedCache: SearchCache | undefined;
let sharedCacheKey: string | undefined;
function cacheFor(config: Config): SearchCache {
	const key = `${config.cacheTtlMs}:${config.cacheMax}`;
	if (!sharedCache || sharedCacheKey !== key) {
		sharedCache = new SearchCache({ttlMs: config.cacheTtlMs, max: config.cacheMax});
		sharedCacheKey = key;
	}
	return sharedCache;
}

/** Session-local: one page cache per TTL/size pair; recreated when the config changes. */
let sharedFetchCache: FetchCache | undefined;
let sharedFetchCacheKey: string | undefined;
function fetchCacheFor(config: Config): FetchCache {
	const key = `${config.cacheTtlMs}:${config.cacheMax}`;
	if (!sharedFetchCache || sharedFetchCacheKey !== key) {
		sharedFetchCache = new FetchCache({ttlMs: config.cacheTtlMs, max: config.cacheMax});
		sharedFetchCacheKey = key;
	}
	return sharedFetchCache;
}

function renderPage(page: import('./fetch.js').Page): string {
	return `# ${page.title}\n\n${page.url}\n\n${page.text}`;
}

function renderSearch(response: SearchResponse): string {
	const lines = response.results.map(
		(result, index) =>
			`${index + 1}. ${result.title} [${result.engine}]\n   ${result.url}${result.snippet ? `\n   ${result.snippet.slice(0, 200)}` : ''}`,
	);
	const failed = response.failures.length
		? `\n\n(failed: ${response.failures.map((failure) => `${failure.engine}: ${failure.reason}`).join('; ')})`
		: '';
	return `${lines.join('\n\n')}${failed}`;
}

export default function (pi: ExtensionAPI) {
	pi.registerTool({
		name: 'web_search',
		label: 'Web Search',
		description:
			'Search the web through keyless engines; pick a category for academic, code, reference, news or media results.',
		promptSnippet: 'Search the web through keyless engines; results name their source URL',
		promptGuidelines: [
			'Use web_search before answering factual, current or technical questions; do not rely on the model alone for things you can check.',
			'Pass a category to web_search when the question is academic, about code, about books or references, or about news.',
			'For deep academic search, use web_search with engines: ["europepmc"] explicitly — it may take longer and falls back to a simplified query on timeout.',
			'devto searches by tags: name it in web_search engines and use 1–3 key terms.',
			'Cite the URLs that web_search returned in the answer, so the user can check the claims.',
		],
		parameters: SEARCH_PARAMETERS,
		async execute(_toolCallId, params, signal) {
			const query = String(params.query ?? '').trim();
			if (!query) return text('web_search: the query is empty');
			try {
				const config = loadConfig();
				const category = typeof params.category === 'string' ? params.category : config.category;
				const engines = Array.isArray(params.engines)
					? params.engines.map(String)
					: config.engines;
				const limit = typeof params.limit === 'number' ? params.limit : config.limit;
				const mode =
					params.mode === 'all' || params.mode === 'first' ? params.mode : config.mode;

				const cacheKey = SearchCache.key(query, category, engines, limit, mode);
				const cached = cacheFor(config).get(cacheKey);
				if (cached) {
					return text(renderSearch(cached), {
						cached: true,
						engines: cached.engines,
						count: cached.results.length,
						failures: cached.failures,
						skipped: cached.skipped,
					});
				}

				const response = await search(loadEngines(config), query, {
					category,
					engines,
					limit,
					mode,
					signal,
					quota: quotaGate(storeFor(config), config.quota),
					pacing: config.minIntervalMs,
				});
				cacheFor(config).set(cacheKey, response);
				return text(
					renderSearch(response),
					{engines: response.engines, count: response.results.length, failures: response.failures, skipped: response.skipped},
				);
			} catch (error) {
				return text(`web_search: ${(error as Error).message}`);
			}
		},
	});

	pi.registerTool({
		name: 'web_fetch',
		label: 'Web Fetch',
		description:
			'Fetch a web page and return its readable text: HTML is stripped to text, plain text and JSON are returned as-is, PDFs are text-extracted. Refuses private hosts (localhost, 10/8, 192.168/16, ...) at connect time.',
		promptSnippet: 'Fetch a web page and return its readable text',
		promptGuidelines: [
			'Use web_fetch when a web_search result’s snippet is not enough to answer the question.',
			'Do not call web_fetch twice for the same URL in one session; reuse the text it returned.',
			'web_fetch reads HTML, plain text, JSON and PDF; a scanned PDF has no text layer and will say so.',
		],
		parameters: FETCH_PARAMETERS,
		async execute(_toolCallId, params, signal) {
			const url = String(params.url ?? '').trim();
			if (!url) return text('web_fetch: the url is empty');
			try {
				const config = loadConfig();
				const cache = fetchCacheFor(config);
				const hit = cache.get(url);
				if (hit) {
					return text(renderPage(hit), {
						cached: true,
						url: hit.url,
						title: hit.title,
						contentType: hit.contentType,
						kind: hit.kind,
						truncated: hit.truncated,
					});
				}
				const page = await fetchPage(url, {
					timeoutMs: config.timeoutMs,
					signal,
					pdfMaxPages: config.pdfMaxPages,
					cache,
				});
				return text(renderPage(page), {
					url: page.url,
					title: page.title,
					contentType: page.contentType,
					kind: page.kind,
					truncated: page.truncated,
				});
			} catch (error) {
				return text(`web_fetch: ${(error as Error).message}`);
			}
		},
	});
}
