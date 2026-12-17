import type {CheerioAPI} from 'cheerio';
import {filterValues, filteredQuery, urlFragments} from './filters.js';
import type {Filters} from './filters.js';
import {fillTemplate, httpGet, HttpError} from './http.js';
import {tagQueryString} from './query.js';
import type {EngineResult, FieldSpec, XmlEngine} from './types.js';

/**
 * `link/@href` reads the `href` attribute of the first `link`; `author/name`
 * reads the text of the first `author > name`. A trailing `@name` is the only
 * special form, so an element literally named `@x` cannot be addressed — no
 * feed does that.
 */
function splitPath(path: string): {selector: string; attr?: string} {
	const parts = path.split('/').filter(Boolean);
	const last = parts[parts.length - 1] ?? '';
	if (last.startsWith('@')) {
		return {selector: parts.slice(0, -1).join(' ') || '*', attr: last.slice(1)};
	}
	return {selector: parts.join(' ')};
}

function readField($: CheerioAPI, item: unknown, spec: FieldSpec): string | undefined {
	if (!spec.path) return undefined;
	const {selector, attr} = splitPath(spec.path);
	const element = $(item as never).find(selector).first();
	if (!element.length) return undefined;
	const value = attr ? element.attr(attr) : element.text();
	if (!value) return undefined;
	const text = value.replace(/\s+/g, ' ').trim();
	return text || undefined;
}

/** Run one XML feed engine (Atom, RSS): fetch, walk the results path, map the fields. */
export async function runXmlEngine(
	engine: XmlEngine,
	query: string,
	options: {limit: number; signal?: AbortSignal; timeoutMs?: number; filters?: Filters},
): Promise<{results: EngineResult[]; skipped: number}> {
	const {load} = await import('cheerio');
	const filters = options.filters ?? {};
	const limit = Math.max(1, Math.min(engine.limit ?? options.limit, options.limit));
	const values = filterValues(engine, filters, limit);
	const text = filteredQuery(engine, query, filters);
	const tags = engine.queryStyle === 'tags' ? tagQueryString(text) : undefined;
	const sortUrl = filters.sort === 'date' ? engine.sort?.dateUrl : undefined;
	const base = fillTemplate(sortUrl ?? engine.url, {query: text, tags, ...values});
	const fragments = urlFragments(engine, filters);
	const url = fragments.length
		? `${base}${base.includes('?') ? '&' : '?'}${fragments.join('&')}`
		: base;
	const body = engine.body ? fillTemplate(engine.body, {query: text, tags, ...values}) : undefined;
	const {text: responseText} = await httpGet(url, {
		method: engine.method,
		body,
		headers: engine.headers,
		timeoutMs: options.timeoutMs ?? engine.timeoutMs,
		signal: options.signal,
		// Recipes are trusted config: a local or private endpoint is allowed.
		allowPrivate: true,
	});

	// An HTML error page or a JSON error body parsed as XML would silently
	// match nothing; name the real problem instead.
	if (!/^\s*</.test(responseText)) {
		throw new HttpError('recipe', `${engine.name}: the response is not XML`);
	}

	const $ = load(responseText, {xmlMode: true});
	const selector = engine.results.split('/').filter(Boolean).join(' ');
	const items = $(selector).toArray();

	const results: EngineResult[] = [];
	let skipped = 0;
	for (const item of items) {
		const title = readField($, item, engine.fields.title);
		if (!title) {
			skipped++;
			continue;
		}
		const rawUrl = readField($, item, engine.fields.url);
		const resultUrl = rawUrl ? (engine.urlPrefix ? engine.urlPrefix + rawUrl : rawUrl) : undefined;
		if (!resultUrl) {
			skipped++;
			continue;
		}
		const snippet = engine.fields.snippet ? readField($, item, engine.fields.snippet) : undefined;
		const published = engine.fields.published ? readField($, item, engine.fields.published) : undefined;
		results.push({
			title,
			url: resultUrl,
			...(snippet ? {snippet} : {}),
			...(published ? {published} : {}),
		});
		if (results.length >= limit) break;
	}
	return {results, skipped};
}
