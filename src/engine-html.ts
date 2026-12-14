import {load} from 'cheerio';
import {fillTemplate, httpGet, HttpError} from './http.js';
import type {FieldSpec, HtmlEngine, SearchResult} from './types.js';

function readField(
	$: ReturnType<typeof load>,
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

/** Run one HTML engine: fetch, check blocked/ready/empty, map the items. */
export async function runHtmlEngine(
	engine: HtmlEngine,
	query: string,
	options: {limit: number; signal?: AbortSignal},
): Promise<SearchResult[]> {
	const url = fillTemplate(engine.url, {query});
	const body = engine.body ? fillTemplate(engine.body, {query}) : undefined;
	const {text, url: finalUrl} = await httpGet(url, {
		method: engine.method,
		body,
		headers: engine.headers,
		timeoutMs: engine.timeoutMs,
		signal: options.signal,
	});

	const $ = load(text);

	for (const selector of engine.blocked ?? []) {
		if ($(selector).length) {
			throw new HttpError('blocked', `${engine.name}: found ${selector}`);
		}
	}

	if (engine.ready && !$(engine.ready).length) {
		if (engine.empty && $(engine.empty).length) return [];
		throw new HttpError('recipe', `${engine.name}: no element matches ready (${engine.ready})`);
	}

	const limit = Math.min(engine.limit ?? options.limit, options.limit);
	const results: SearchResult[] = [];
	for (const item of $(engine.item).toArray()) {
		const title = readField($, item, engine.fields.title, finalUrl);
		const resultUrl = readField($, item, engine.fields.url, finalUrl);
		if (!title || !resultUrl) continue;
		const snippet = engine.fields.snippet
			? readField($, item, engine.fields.snippet, finalUrl)
			: undefined;
		results.push({title, url: resultUrl, ...(snippet ? {snippet} : {})});
		if (results.length >= limit) break;
	}

	if (results.length === 0) {
		throw new HttpError('recipe', `${engine.name}: ready matched but no item had a title and a url`);
	}
	return results;
}
