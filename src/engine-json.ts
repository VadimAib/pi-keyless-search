import {fillItemTemplate, fillTemplate, httpGet, HttpError} from './http.js';
import {getPath, getString} from './path.js';
import {tagQueryString} from './query.js';
import type {FieldSpec, JsonEngine, SearchResult} from './types.js';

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
			return String(value);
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
	options: {limit: number; signal?: AbortSignal; timeoutMs?: number},
): Promise<{results: SearchResult[]; skipped: number}> {
	const tags = engine.queryStyle === 'tags' ? tagQueryString(query) : undefined;
	const url = fillTemplate(engine.url, {query, tags});
	const body = engine.body ? fillTemplate(engine.body, {query, tags}) : undefined;
	const {text} = await httpGet(url, {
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
		data = JSON.parse(text);
	} catch {
		throw new HttpError('recipe', `${engine.name}: the response is not JSON`);
	}

	const items = getPath(data, engine.results);
	if (!Array.isArray(items)) {
		throw new HttpError('recipe', `${engine.name}: no array at "${engine.results}"`);
	}

	const limit = Math.min(engine.limit ?? options.limit, options.limit);
	const results: SearchResult[] = [];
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
		results.push({
			title,
			url: resultUrl,
			...(snippet ? {snippet} : {}),
		});
		if (results.length >= limit) break;
	}
	return {results, skipped};
}
