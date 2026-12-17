import {filterValues, filteredQuery, urlFragments} from './filters.js';
import type {Filters} from './filters.js';
import {fillTemplate, httpGet, HttpError} from './http.js';
import {getPath, getScalar, getString} from './path.js';
import {tagQueryString} from './query.js';
import type {EngineResult, FieldSpec, JsonEngine} from './types.js';

/** JSON APIs often return HTML fragments (highlighting, abstracts): strip them. */
function stripHtml(value: string): string {
	return value
		.replace(/<[^>]+>/g, '')
		.replaceAll('&nbsp;', ' ')
		.replaceAll('&amp;', '&')
		.replaceAll('&lt;', '<')
		.replaceAll('&gt;', '>')
		.replaceAll('&quot;', '"')
		.replaceAll('&#39;', "'")
		.replace(/\s+/g, ' ')
		.trim();
}

function readField(item: unknown, spec: FieldSpec): string | undefined {
	if (!spec.path) return undefined;
	const value = getString(item, spec.path);
	if (!value) return undefined;
	const text = stripHtml(value);
	return text || undefined;
}

/** A date field may be a number (a year) in some APIs; read it as text. */
function readScalar(item: unknown, spec: FieldSpec): string | undefined {
	if (!spec.path) return undefined;
	const value = getScalar(item, spec.path);
	if (!value) return undefined;
	const text = stripHtml(value);
	return text || undefined;
}

/** Build a result URL: `urlTemplate` wins over `urlPrefix + url field`. */
function buildUrl(
	engine: JsonEngine,
	item: Record<string, unknown>,
	rawUrl: string | undefined,
): string | undefined {
	if (engine.urlTemplate) {
		let missing = false;
		const url = engine.urlTemplate.replaceAll(/\{([^}]+)\}/g, (_match, key) => {
			const value = item[key];
			if (value === null || value === undefined || value === '') {
				missing = true;
				return '';
			}
			return encodeURIComponent(String(value));
		});
		if (missing) return undefined;
		return url || undefined;
	}
	if (!rawUrl) return undefined;
	return engine.urlPrefix ? engine.urlPrefix + rawUrl : rawUrl;
}

/** Run one JSON-API engine: fetch, walk the results path, map the fields. */
export async function runJsonEngine(
	engine: JsonEngine,
	query: string,
	options: {limit: number; signal?: AbortSignal; timeoutMs?: number; filters?: Filters},
): Promise<{results: EngineResult[]; skipped: number}> {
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
	const {text: responseText} = await httpGet(url, {
		method: engine.method,
		body,
		headers: engine.headers,
		timeoutMs: options.timeoutMs ?? engine.timeoutMs,
		signal: options.signal,
		// Recipes are trusted config: a local or private endpoint is allowed.
		allowPrivate: true,
	});

	let data: unknown;
	try {
		data = JSON.parse(responseText);
	} catch {
		throw new HttpError('recipe', `${engine.name}: the response is not JSON`);
	}

	const items = getPath(data, engine.results);
	if (!Array.isArray(items)) {
		throw new HttpError('recipe', `${engine.name}: no array at "${engine.results}"`);
	}

	const results: EngineResult[] = [];
	let skipped = 0;
	for (const item of items) {
		if (typeof item !== 'object' || item === null) {
			skipped++;
			continue;
		}
		const title = readField(item, engine.fields.title);
		if (!title) {
			skipped++;
			continue;
		}
		const rawUrl = readField(item, engine.fields.url);
		const resultUrl = buildUrl(engine, item as Record<string, unknown>, rawUrl);
		if (!resultUrl) {
			skipped++;
			continue;
		}
		const snippet = engine.fields.snippet ? readField(item, engine.fields.snippet) : undefined;
		const published = engine.fields.published ? readScalar(item, engine.fields.published) : undefined;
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
