import {FetchCache, SearchCache} from './cache.js';
import {search} from './chain.js';
import {loadConfig} from './config.js';
import type {Config} from './config.js';
import {clearState, doctor} from './doctor.js';
import {fetchPage, clampMaxChars} from './fetch.js';
import {readFilters} from './filters.js';
import {QuotaStore, quotaGate, quotaPath} from './quota.js';
import {loadEngines} from './recipes.js';
import type {Engine, SearchResponse} from './types.js';

/**
 * The slice of pi's extension API this extension uses. Declared locally so the
 * package has no dependency on the host: pi passes the API to the default
 * export, and tool parameters are plain JSON Schema.
 */
type ToolContext = {
	/** The folder pi runs in; a `pi-keyless-search.json` there overrides the global config. */
	cwd?: string;
	/** Present on the real context; a folder config is ignored in an untrusted project. */
	isProjectTrusted?: () => boolean;
};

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
		onUpdate?: unknown,
		ctx?: ToolContext,
	) => Promise<{
		content: {type: 'text'; text: string}[];
		details?: Record<string, unknown>;
		isError?: boolean;
	}>;
};

type ExtensionAPI = {
	registerTool(definition: ToolDefinition): void;
	/** Optional: a test harness may register tools only. */
	registerCommand?(
		name: string,
		options: {
			description?: string;
			handler: (args: string, ctx: CommandContext) => Promise<void> | void;
		},
	): void;
};

type CommandContext = {
	cwd?: string;
	isProjectTrusted?: () => boolean;
	ui: {notify(message: string, level?: 'info' | 'warning' | 'error'): void};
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
		since: {
			type: 'string',
			description:
				'Only results published on or after this day (YYYY-MM-DD). Engines that take no date filter are listed in details.filtersIgnored; a chain where none supports it is an error',
		},
		until: {
			type: 'string',
			description: 'Only results published before this day (YYYY-MM-DD), exclusive',
		},
		page: {
			type: 'number',
			description:
				'Page number, 1-based (default 1). Engines without paging answer page 1',
		},
		sort: {
			type: 'string',
			enum: ['relevance', 'date'],
			description: '"relevance" (default) or "date" (newest first, where the engine supports it)',
		},
		lang: {
			type: 'string',
			description:
				'Language code (ISO 639-1: ru, ja, zh, de, fr, es, en); keeps only engines that declare it. Ignored when engines is set',
		},
	},
	required: ['query'],
} as const;

const FETCH_PARAMETERS = {
	type: 'object',
	properties: {
		url: {type: 'string', description: 'The page to fetch'},
		maxChars: {
			type: 'number',
			description:
				'Cap on the returned text, in characters (default 30 000, range 1 000–200 000); a cut text ends with [truncated]',
		},
	},
	required: ['url'],
} as const;

function text(value: string, details?: Record<string, unknown>) {
	return {
		content: [{type: 'text' as const, text: value}],
		details: {ok: true, ...details},
	};
}

/**
 * A failed call is an error result, not a successful answer that happens to
 * start with the tool name: pi shows it as an error, and `details.ok: false`
 * lets a programmatic caller tell the two apart. `isError` is used instead of
 * a thrown error so the details survive.
 */
function failure(tool: string, message: string) {
	return {
		content: [{type: 'text' as const, text: `${tool}: ${message}`}],
		details: {ok: false},
		isError: true,
	};
}

/**
 * The folder config applies only in a trusted project: a recipe can point at
 * any host, so an untrusted checkout must not be able to redirect a query.
 */
function projectCwd(ctx: ToolContext | undefined): string | undefined {
	if (!ctx?.cwd) return undefined;
	if (ctx.isProjectTrusted?.() === false) return undefined;
	return ctx.cwd;
}

/**
 * Session-local: one quota store per resolved file. The default file path
 * comes from `quotaPath` (`PI_KEYLESS_SEARCH_STATE`, `%LOCALAPPDATA%`, `~/.cache`);
 * `quotaFile` in the config points elsewhere.
 */
let sharedQuota: QuotaStore | undefined;
let sharedQuotaPath: string | undefined;
function storeFor(config: Config): QuotaStore | undefined {
	// The store holds quotas and cooldowns; either feature keeps it alive.
	if (!config.quotaEnabled && !config.cooldownEnabled) return undefined;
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

/** Drop the session caches and the shared quota store, so the next call starts
 * from the files on disk. */
function resetSession(): void {
	sharedCache = undefined;
	sharedFetchCache = undefined;
	sharedQuota = undefined;
}

function renderSearch(response: SearchResponse): string {
	const failed = response.failures.length
		? `\n\n(failed: ${response.failures.map((entry) => `${entry.engine}: ${entry.reason}`).join('; ')})`
		: '';
	const ignored = response.filtersIgnored.length
		? `\n\n(filter not applied by: ${response.filtersIgnored.join(', ')})`
		: '';
	if (response.results.length === 0) return `No results.${failed}${ignored}`;
	const lines = response.results.map(
		(result, index) =>
			`${index + 1}. ${result.title} [${result.engine}]\n   ${result.url}${result.snippet ? `\n   ${result.snippet.slice(0, 200)}` : ''}`,
	);
	return `${lines.join('\n\n')}${failed}${ignored}`;
}

/** CJK scripts: Chinese ideographs, Japanese kana, Korean hangul. */
const CJK_SCRIPT = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/;
/** Cyrillic script. */
const CYRILLIC_SCRIPT = /[\u0400-\u04ff]/;

/**
 * A user-facing hint appended to an empty answer: when the query's script
 * matches no language the engines in the chain declare, say so and suggest a
 * way forward. `chain` is the set of engines the search actually ran.
 */
function languageHint(query: string, chain: Engine[]): string | undefined {
	if (CJK_SCRIPT.test(query)) {
		return '\n\nHint: your query is in Chinese, Japanese or Korean. The built-in keyless engines index few Asian technical articles — try rephrasing in English, or open a known URL with web_fetch.';
	}
	if (CYRILLIC_SCRIPT.test(query)) {
		const supported = new Set<string>();
		for (const engine of chain) for (const code of (engine.languages ?? [])) supported.add(code);
		if (supported.has('ru')) return undefined;
		return '\n\nHint: your query is in Russian, but none of the selected engines declare Russian support. duckduckgo and cyberleninka search in Russian — add them to engines, or rephrase the query in English.';
	}
	return undefined;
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
			'Pass since/until (YYYY-MM-DD) or sort: "date" to web_search only when the question needs a date range or the newest items; most engines take no date filter and say so in details.filtersIgnored.',
			'Cite the URLs that web_search returned in the answer, so the user can check the claims.',
		],
		parameters: SEARCH_PARAMETERS,
		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			const query = String(params.query ?? '').trim();
			if (!query) return failure('web_search', 'the query is empty');
			try {
				const config = loadConfig({cwd: projectCwd(ctx)});
				const category = typeof params.category === 'string' ? params.category : config.category;
				const engines = Array.isArray(params.engines)
					? params.engines.map(String)
					: config.engines;
				const limit = typeof params.limit === 'number' ? params.limit : config.limit;
				const mode =
					params.mode === 'all' || params.mode === 'first' ? params.mode : config.mode;
				const lang = typeof params.lang === 'string' ? params.lang : config.lang;
				const filters = readFilters({
					since: params.since,
					until: params.until,
					page: params.page,
					sort: params.sort,
				});

				const allEngines = loadEngines(config);
				const chainEngines = engines
					? allEngines.filter((e) => engines.includes(e.name))
					: allEngines.filter((e) => !e.disabled && e.category === category);
				const cacheKey = SearchCache.key(query, category, engines, limit, mode, filters, lang);
				const cached = cacheFor(config).get(cacheKey);
				if (cached) {
					return text(
						cached.results.length === 0
							? `${renderSearch(cached)}${languageHint(query, chainEngines) ?? ''}`
							: renderSearch(cached),
						{
							cached: true,
							engines: cached.engines,
						count: cached.results.length,
						failures: cached.failures,
						skipped: cached.skipped,
						filtersIgnored: cached.filtersIgnored,
					});
				}

				const response = await search(allEngines, query, {
					category,
					engines,
					limit,
					mode,
					signal,
					quota: quotaGate(storeFor(config), config.quota, {
						quotaEnabled: config.quotaEnabled,
						cooldownEnabled: config.cooldownEnabled,
					}),
					pacing: config.minIntervalMs,
					filters,
					lang,
				});
				cacheFor(config).set(cacheKey, response);
				return text(
					response.results.length === 0
						? `${renderSearch(response)}${languageHint(query, chainEngines) ?? ''}`
						: renderSearch(response),
					{
						engines: response.engines,
						count: response.results.length,
						failures: response.failures,
						skipped: response.skipped,
						filtersIgnored: response.filtersIgnored,
					},
				);
			} catch (error) {
				return failure('web_search', (error as Error).message);
			}
		},
	});

	pi.registerTool({
		name: 'web_fetch',
		label: 'Web Fetch',
		description:
			'Fetch a web page and return its readable text: HTML is rendered as Markdown with the main content picked and the page chrome dropped, plain text and JSON are returned as-is, PDFs are text-extracted. Refuses private hosts (localhost, 10/8, 192.168/16, ...) at connect time.',
		promptSnippet: 'Fetch a web page and return its readable text',
		promptGuidelines: [
			'Use web_fetch when a web_search result’s snippet is not enough to answer the question.',
			'Do not call web_fetch twice for the same URL in one session; reuse the text it returned.',
			'web_fetch reads HTML, plain text, JSON and PDF; a scanned PDF has no text layer and will say so.',
		],
		parameters: FETCH_PARAMETERS,
		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			const url = String(params.url ?? '').trim();
			if (!url) return failure('web_fetch', 'the url is empty');
			try {
				const config = loadConfig({cwd: projectCwd(ctx)});
				const maxChars = clampMaxChars(
					typeof params.maxChars === 'number' ? params.maxChars : config.maxChars,
				);
				const cache = fetchCacheFor(config);
				const hit = cache.get(FetchCache.key(url, maxChars));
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
					maxChars,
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
				return failure('web_fetch', (error as Error).message);
			}
		},
	});

	pi.registerCommand?.('websearch', {
		description:
			'Diagnose pi-keyless-search: /websearch doctor [--probe] [--query "..."]; clear the persisted quotas and parks: /websearch state clear',
		async handler(args, ctx) {
			const words = args.trim().split(/\s+/).filter(Boolean);
			const [sub, ...rest] = words;
			const cwd = projectCwd(ctx);
			try {
				if (sub === 'doctor') {
					const queryIndex = rest.indexOf('--query');
					const lines = await doctor({
						cwd,
						probe: rest.includes('--probe'),
						query: queryIndex === -1 ? undefined : rest[queryIndex + 1],
					});
					ctx.ui.notify(lines.join('\n'), 'info');
					return;
				}
				if (sub === 'state' && rest[0] === 'clear') {
					const line = clearState(loadConfig({cwd}));
					resetSession();
					ctx.ui.notify(line, 'info');
					return;
				}
				ctx.ui.notify('usage: /websearch doctor [--probe] | /websearch state clear', 'warning');
			} catch (error) {
				ctx.ui.notify(`websearch: ${(error as Error).message}`, 'error');
			}
		},
	});
}
