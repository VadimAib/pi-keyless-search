import {fillTemplate, httpGet, HttpError} from './http.js';
import {getPath, getString} from './path.js';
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

/** Run one JSON-API engine: fetch, walk the results path, map the fields. */
export async function runJsonEngine(
	engine: JsonEngine,
	query: string,
	options: {limit: number; signal?: AbortSignal},
): Promise<SearchResult[]> {
	const url = fillTemplate(engine.url, {query});
	const body = engine.body ? fillTemplate(engine.body, {query}) : undefined;
	const {text} = await httpGet(url, {
		method: engine.method,
		body,
		headers: engine.headers,
		timeoutMs: engine.timeoutMs,
		signal: options.signal,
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
	for (const item of items) {
		const title = readField(item, engine.fields.title);
		const rawUrl = readField(item, engine.fields.url);
		if (!title || !rawUrl) continue;
		const snippet = engine.fields.snippet ? readField(item, engine.fields.snippet) : undefined;
		results.push({
			title,
			url: engine.urlPrefix ? engine.urlPrefix + rawUrl : rawUrl,
			...(snippet ? {snippet} : {}),
		});
		if (results.length >= limit) break;
	}
	return results;
}
