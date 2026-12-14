import {runHtmlEngine} from './engine-html.js';
import {runJsonEngine} from './engine-json.js';
import {HttpError} from './http.js';
import type {Engine, EngineFailure, SearchResponse} from './types.js';

export type SearchOptions = {
	/** Restrict the chain to one category (`web`, `academic`, `code`, ...). */
	category?: string;
	/** Explicit engine names, in order; overrides `category`. */
	engines?: string[];
	limit?: number;
	signal?: AbortSignal;
};

function run(engine: Engine, query: string, limit: number, signal?: AbortSignal) {
	return engine.kind === 'json'
		? runJsonEngine(engine, query, {limit, signal})
		: runHtmlEngine(engine, query, {limit, signal});
}

/**
 * Try the engines in order and stop at the first answer. A blocked engine, a
 * timeout or a broken recipe is recorded as a failure and the chain moves on;
 * an engine that answers with no results is a failure too, since the caller
 * asked for results.
 */
export async function search(
	engines: Engine[],
	query: string,
	options: SearchOptions = {},
): Promise<SearchResponse> {
	const limit = options.limit ?? 10;
	const chain = options.engines?.length
		? options.engines
				.map((name) => engines.find((engine) => engine.name === name))
				.filter((engine): engine is Engine => engine !== undefined)
		: engines
				.filter((engine) => !engine.disabled && (!options.category || engine.category === options.category))
				// An explicit list keeps the caller's order; a category runs its
				// engines by `order` (default 100), ties broken by name.
				.sort((a, b) => (a.order ?? 100) - (b.order ?? 100) || a.name.localeCompare(b.name));

	if (chain.length === 0) {
		throw new Error(
			options.engines?.length
				? `no such engine: ${options.engines.join(', ')}`
				: `no engines in category "${options.category}"`,
		);
	}

	const failures: EngineFailure[] = [];
	for (const engine of chain) {
		options.signal?.throwIfAborted();
		try {
			const results = await run(engine, query, limit, options.signal);
			if (results.length > 0) {
				return {
					results: results.map((result) => ({...result, engine: engine.name})),
					engines: [engine.name],
					failures,
				};
			}
			failures.push({engine: engine.name, reason: 'no results'});
		} catch (error) {
			const reason =
				error instanceof HttpError ? `${error.kind}: ${error.message}` : (error as Error).message;
			failures.push({engine: engine.name, reason});
		}
	}

	throw new Error(
		`every engine failed: ${failures.map((failure) => `${failure.engine} (${failure.reason})`).join('; ')}`,
	);
}
