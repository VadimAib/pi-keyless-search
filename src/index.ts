import {FetchCache, SearchCache} from './cache.js';
import {chainFor, search} from './chain.js';
import {loadConfig} from './config.js';
import type {Config} from './config.js';
import {clearState, doctor} from './doctor.js';
import {fetchPage, fetchPages, clampMaxChars} from './fetch.js';
import type {Page, PageOutcome} from './fetch.js';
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
		url: {type: 'string', description: 'The page to fetch (or use urls for up to three)'},
		urls: {
			type: 'array',
			items: {type: 'string'},
			description:
				'Up to three pages to fetch in one call; each comes back as its own section, and one failure does not hide the others',
		},
		maxChars: {
			type: 'number',
			description:
				'Cap on the returned text, in characters (default 30 000, range 1 000–200 000); a cut text ends with [truncated]',
		},
	},
	required: [],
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

function renderPage(page: Page): string {
	return `# ${page.title}\n\n${page.url}\n\n${page.text}`;
}

/** One section per URL, so a batch reads as separate pages. */
export function renderPages(outcomes: PageOutcome[]): string {
	return outcomes
		.map((outcome) =>
			outcome.page ? renderPage(outcome.page) : `# ${outcome.url}\n\n[error: ${outcome.error}]`,
		)
		.join('\n\n---\n\n');
}

/** `2026-08-20T08:48:51Z` → `2026-08-20`; a bare year stays as it is. */
function shortDate(value: string): string {
	const iso = /^(\d{4}-\d{2}-\d{2})/.exec(value);
	return iso ? iso[1] : value.slice(0, 24);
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
			`${index + 1}. ${result.title} [${result.engine}]${result.published ? ` · ${shortDate(result.published)}` : ''}\n   ${result.url}${result.snippet ? `\n   ${result.snippet.slice(0, 200)}` : ''}`,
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
 * way forward. `chain` is the set of engines the search actually ran;
 * `allEngines` is every enabled engine, used to check whether a language is
 * supported at all (even if not in the default chain).
 */
function languageHint(query: string, chain: Engine[], allEngines: Engine[]): string | undefined {
	if (CJK_SCRIPT.test(query)) {
		const supported = new Set<string>();
		for (const engine of allEngines) for (const code of (engine.languages ?? [])) supported.add(code);

		const hasKana = /[\u3040-\u30ff]/.test(query); // hiragana or katakana → Japanese
		const hasHangul = /[\uac00-\ud7af]/.test(query);
		const hasIdeographs = /[\u3400-\u4dbf\u4e00-\u9fff]/.test(query);

		// Japanese mixes kana with kanji (shared with Chinese), so kana wins.
		if (hasKana && supported.has('ja')) {
			const chainCodes = new Set<string>();
			for (const engine of chain) for (const code of (engine.languages ?? [])) chainCodes.add(code);
			if (chainCodes.has('ja')) return undefined;
			return '\n\nHint: your query is in Japanese. Pass lang: "ja" to reach the Japanese engines (duckduckgo-ja, wikipedia-ja, qiita-com).';
		}
		if (hasHangul && supported.has('ko')) {
			const chainCodes = new Set<string>();
			for (const engine of chain) for (const code of (engine.languages ?? [])) chainCodes.add(code);
			if (chainCodes.has('ko')) return undefined;
			return '\n\nHint: your query is in Korean. Pass lang: "ko" to reach the Korean engines (duckduckgo-ko, wikipedia-ko).';
		}
		if (hasIdeographs && supported.has('zh')) {
			const chainCodes = new Set<string>();
			for (const engine of chain) for (const code of (engine.languages ?? [])) chainCodes.add(code);
			if (chainCodes.has('zh')) return undefined;
			return '\n\nHint: your query is in Chinese. Pass lang: "zh" to reach the Chinese engines (duckduckgo-zh, wikipedia-zh).';
		}
		return '\n\nHint: your query is in Chinese, Japanese or Korean. None of the built-in engines declare support for that script — rephrase the query in English.';
	}
	if (CYRILLIC_SCRIPT.test(query)) {
		const supported = new Set<string>();
		for (const engine of chain) for (const code of (engine.languages ?? [])) supported.add(code);
		if (supported.has('ru')) return undefined;
		return '\n\nHint: your query is in Russian, but none of the selected engines declare Russian support. Pass lang: "ru" (duckduckgo, cyberleninka, wikipedia-ru), or rephrase the query in English.';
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
				// The hint must describe the chain that actually ran, not every
				// enabled engine: a language-specific engine is not in the default
				// chain, so it cannot answer a query it was never asked.
				const chainEngines = chainFor(allEngines, {category, engines, lang});
				const cacheKey = SearchCache.key(query, category, engines, limit, mode, filters, lang);
				const cached = cacheFor(config).get(cacheKey);
				if (cached) {
					return text(
						cached.results.length === 0
							? `${renderSearch(cached)}${languageHint(query, chainEngines, allEngines) ?? ''}`
							: renderSearch(cached),
						{
							cached: true,
							engines: cached.engines,
							count: cached.results.length,
							failures: cached.failures,
							skipped: cached.skipped,
							unwrapped: cached.unwrapped,
							filtersIgnored: cached.filtersIgnored,
						},
					);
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
						? `${renderSearch(response)}${languageHint(query, chainEngines, allEngines) ?? ''}`
						: renderSearch(response),
					{
						engines: response.engines,
						count: response.results.length,
						failures: response.failures,
						skipped: response.skipped,
						unwrapped: response.unwrapped,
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
			'Pass urls to web_fetch (up to three) to fetch several pages in one call; each page comes back as its own section.',
			'web_fetch reads HTML, plain text, JSON and PDF; a scanned PDF has no text layer and will say so.',
		],
		parameters: FETCH_PARAMETERS,
		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			const single = String(params.url ?? '').trim();
			const urls = Array.isArray(params.urls)
				? params.urls.map((value) => String(value).trim()).filter(Boolean)
				: [];
			const list = urls.length ? urls : single ? [single] : [];
			if (list.length === 0) return failure('web_fetch', 'the url is empty');
			if (list.length > 3) return failure('web_fetch', 'at most three urls per call');
			try {
				const config = loadConfig({cwd: projectCwd(ctx)});
				const maxChars = clampMaxChars(
					typeof params.maxChars === 'number' ? params.maxChars : config.maxChars,
				);
				const cache = fetchCacheFor(config);
				const options = {
					timeoutMs: config.timeoutMs,
					signal,
					pdfMaxPages: config.pdfMaxPages,
					maxChars,
					cache,
				};
				if (list.length === 1) {
					const url = list[0];
					const hit = cache.get(FetchCache.key(url, maxChars));
					if (hit) {
						return text(renderPage(hit), {
							cached: true,
							url: hit.url,
							title: hit.title,
							contentType: hit.contentType,
							kind: hit.kind,
							truncated: hit.truncated,
							...(hit.probableJsRendered ? {probableJsRendered: true} : {}),
						});
					}
					const page = await fetchPage(url, options);
					return text(renderPage(page), {
						url: page.url,
						title: page.title,
						contentType: page.contentType,
						kind: page.kind,
						truncated: page.truncated,
						...(page.probableJsRendered ? {probableJsRendered: true} : {}),
					});
				}
				const outcomes = await fetchPages(list, options);
				const pages = outcomes.map((outcome) =>
					outcome.page
						? {
								url: outcome.page.url,
								title: outcome.page.title,
								contentType: outcome.page.contentType,
								kind: outcome.page.kind,
								truncated: outcome.page.truncated,
								...(outcome.page.probableJsRendered ? {probableJsRendered: true} : {}),
							}
						: {url: outcome.url, error: outcome.error},
				);
				const count = outcomes.filter((outcome) => outcome.page).length;
				if (count === 0) {
					return {
						content: [
							{
								type: 'text' as const,
								text: `web_fetch: ${outcomes.map((outcome) => `${outcome.url}: ${outcome.error}`).join('; ')}`,
							},
						],
						details: {ok: false, pages},
						isError: true,
					};
				}
				return text(renderPages(outcomes), {pages, count});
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
