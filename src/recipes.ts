import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import type {Config} from './config.js';
import {isDateFilter, isUrlFilter} from './filters.js';
import type {Engine} from './types.js';

const here = dirname(fileURLToPath(import.meta.url));

/** Recipes shipped with the package. */
export const builtinDir = join(here, '..', 'recipes', 'core');

function loadDir(dir: string): Engine[] {
	if (!existsSync(dir)) return [];
	const engines: Engine[] = [];
	for (const entry of readdirSync(dir, {withFileTypes: true})) {
		if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
		const path = join(dir, entry.name);
		try {
			const engine = JSON.parse(readFileSync(path, 'utf8')) as Engine;
			validate(engine);
			engines.push(engine);
		} catch (error) {
			throw new Error(`pi-keyless-search: cannot load ${path}: ${(error as Error).message}`);
		}
	}
	return engines;
}

/** Catch a recipe that would silently send an empty or wrong query. */
function validate(engine: Engine): void {
	if (engine.queryStyle !== undefined && engine.queryStyle !== 'text' && engine.queryStyle !== 'tags') {
		throw new Error(`unknown queryStyle "${engine.queryStyle}" (expected "text" or "tags")`);
	}
	const usesTags = [engine.url ?? '', engine.body ?? '', engine.sort?.dateUrl ?? ''].some(
		(template) => template.includes('{tags}'),
	);
	if (usesTags && engine.queryStyle !== 'tags') {
		throw new Error('{tags} needs "queryStyle": "tags"');
	}
	if (engine.queryStyle === 'tags' && !usesTags) {
		throw new Error('"queryStyle": "tags" needs a {tags} placeholder in url or body');
	}
	// A placeholder nothing fills would be sent literally, so the request would
	// look filtered while the API sees the raw text.
	const templates = [engine.url ?? '', engine.body ?? '', engine.sort?.dateUrl ?? ''];
	const declares = (placeholder: string) => templates.some((template) => template.includes(placeholder));
	for (const [name, filter] of Object.entries(engine.dateFilter ?? {})) {
		if (!isDateFilter(filter)) {
			throw new Error(`dateFilter.${name} must be an object with "param"+"value" or "query"`);
		}
		const url = isUrlFilter(filter);
		const query = typeof filter.query === 'string';
		if (url === query) {
			throw new Error(`dateFilter.${name} needs either "param"+"value" or "query", not both`);
		}
	}
	if (declares('{since}') || declares('{until}')) {
		throw new Error('{since}/{until} are not placeholders; declare "dateFilter" instead');
	}
	if (declares('{page}') && !engine.paging) {
		throw new Error('{page} needs "paging"');
	}
	if (engine.paging && !declares('{page}')) {
		throw new Error('"paging" needs a {page} placeholder in url or body');
	}
	if (engine.sort?.date !== undefined && typeof engine.sort.date !== 'string') {
		throw new Error('sort.date must be a url fragment string');
	}
	if (engine.sort?.dateUrl !== undefined) {
		if (typeof engine.sort.dateUrl !== 'string') {
			throw new Error('sort.dateUrl must be a url template string');
		}
		if (engine.sort.date !== undefined) {
			throw new Error('sort needs either "date" or "dateUrl", not both');
		}
		// An endpoint that carries no query would answer a different question
		// than the one asked, like a {page} nothing fills.
		if (!engine.sort.dateUrl.includes('{query}') && !engine.sort.dateUrl.includes('{tags}')) {
			throw new Error('sort.dateUrl needs a {query} or {tags} placeholder');
		}
	}
}

/**
 * Built-in engines, then the configured directories on top: a recipe with the
 * same name replaces the earlier one, so a user can fix or replace any engine
 * without touching the package.
 */
export function loadEngines(config: Config): Engine[] {
	const byName = new Map<string, Engine>();
	for (const engine of loadDir(builtinDir)) byName.set(engine.name, engine);
	for (const dir of config.recipes) {
		for (const engine of loadDir(dir)) byName.set(engine.name, engine);
	}
	const engines = [...byName.values()];
	return config.disabled.length
		? engines.filter((engine) => !config.disabled.includes(engine.name))
		: engines;
}
