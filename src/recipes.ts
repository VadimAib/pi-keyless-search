import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import type {Config} from './config.js';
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
			engines.push(JSON.parse(readFileSync(path, 'utf8')) as Engine);
		} catch (error) {
			throw new Error(`pi-websearch: cannot load ${path}: ${(error as Error).message}`);
		}
	}
	return engines;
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
