import type {CheerioAPI} from 'cheerio';
import {filterValues, filteredQuery, urlFragments} from './filters.js';
import type {Filters} from './filters.js';
import {fillTemplate, httpGet, HttpError} from './http.js';
import {tagQueryString} from './query.js';
import type {EngineResult, FieldSpec, HtmlEngine} from './types.js';

function readField(
	$: CheerioAPI,
	item: unknown,
	spec: FieldSpec,
	baseUrl: string,
): string | undefined {
	const element = spec.selector ? $(item as never).find(spec.selector).first() : $(item as never);
	if (!element.length) return undefined;
	const value = spec.attr ? element.attr(spec.attr) : element.text();
	if (!value) return undefined;
	const text = value.replace(/\s+/g, ' ').trim();
	if (!text) return undefined;
	if (spec.attr === 'href' || spec.attr === 'src') {
		try {
			return new URL(text, baseUrl).href;
		} catch {
			return text;
		}
	}
	return text;
}

/** Build a result URL from the `url` field value. */
function buildUrl(rawUrl: string | undefined, baseUrl: string): string | undefined {
	if (!rawUrl) return undefined;
	try {
		return new URL(rawUrl, baseUrl).href;
	} catch {
		return rawUrl;
	}
}

/** Run one HTML engine: fetch, check blocked/ready/empty, map the items. */
export async function runHtmlEngine(
	engine: HtmlEngine,
	query: string,
	options: {limit: number; signal?: AbortSignal; timeoutMs?: number; filters?: Filters},
): Promise<{results: EngineResult[]; skipped: number}> {
	const {load} = await import('cheerio');
	const filters = options.filters ?? {};
	const limit = Math.max(1, Math.min(engine.limit ?? options.limit, options.limit));
	const values = filterValues(engine, filters, limit);
	const text = filteredQuery(engine, query, filters);
	const tags = engine.queryStyle === 'tags' ? tagQueryString(text) : undefined;
	// Date sorting may live in a separate endpoint the recipe declares as sort.dateUrl.
	const sortUrl = filters.sort === 'date' ? engine.sort?.dateUrl : undefined;
	const base = fillTemplate(sortUrl ?? engine.url, {query: text, tags, ...values});
	const fragments = urlFragments(engine, filters);
	const url = fragments.length
		? `${base}${base.includes('?') ? '&' : '?'}${fragments.join('&')}`
		: base;
	const body = engine.body ? fillTemplate(engine.body, {query: text, tags, ...values}) : undefined;
	const {text: page, url: finalUrl} = await httpGet(url, {
		method: engine.method,
		body,
		headers: engine.headers,
		timeoutMs: options.timeoutMs ?? engine.timeoutMs,
		signal: options.signal,
		// Recipes are trusted config: a local or private endpoint is allowed.
		allowPrivate: true,
	});

	const $ = load(page);

	for (const selector of engine.blocked ?? []) {
		if ($(selector).length) {
			throw new HttpError('blocked', `${engine.name}: found ${selector}`);
		}
	}

	if (engine.ready && !$(engine.ready).length) {
		if (engine.empty && $(engine.empty).length) return {results: [], skipped: 0};
		throw new HttpError('recipe', `${engine.name}: no element matches ready (${engine.ready})`);
	}

	const results: EngineResult[] = [];
	let skipped = 0;
	for (const item of $(engine.item).toArray()) {
		const title = readField($, item, engine.fields.title, finalUrl);
		if (!title) {
			skipped++;
			continue;
		}
		const rawUrl = readField($, item, engine.fields.url, finalUrl);
		const resultUrl = buildUrl(rawUrl, finalUrl);
		if (!resultUrl) {
			skipped++;
			continue;
		}
		const snippet = engine.fields.snippet
			? readField($, item, engine.fields.snippet, finalUrl)
			: undefined;
		const published = engine.fields.published
			? readField($, item, engine.fields.published, finalUrl)
			: undefined;
		results.push({
			title,
			url: resultUrl,
			...(snippet ? {snippet} : {}),
			...(published ? {published} : {}),
		});
		if (results.length >= limit) break;
	}

	if (results.length === 0) {
		throw new HttpError('recipe', `${engine.name}: ready matched but no item had a title and a url`);
	}
	return {results, skipped};
}
