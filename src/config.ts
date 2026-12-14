import {existsSync, readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';

export type Config = {
	/** Default category when the tool call names none. */
	category: string;
	/** Default maximum results. */
	limit: number;
	/** Default per-request timeout. */
	timeoutMs: number;
	/** Extra recipe directories; a recipe with the same name replaces a built-in one. */
	recipes: string[];
	/** Explicit engine chain; when set, `category` is ignored. */
	engines?: string[];
	/** Built-in engines to leave out of the default chain. */
	disabled: string[];
	/** Default search mode; when unset, `all` for a category and `first` for an explicit list. */
	mode?: 'all' | 'first';
	/** How long a search answer is cached, in milliseconds. Default 5 minutes. */
	cacheTtlMs: number;
	/** How many search answers the cache keeps. Default 100. */
	cacheMax: number;
};

export const DEFAULTS: Config = {
	category: 'web',
	limit: 10,
	timeoutMs: 15_000,
	recipes: [],
	disabled: [],
	cacheTtlMs: 5 * 60_000,
	cacheMax: 100,
};

export function configPath(): string {
	return process.env.PI_WEBSEARCH_CONFIG ?? join(homedir(), '.config', 'pi-websearch', 'config.json');
}

export function loadConfig(): Config {
	const path = configPath();
	let file: Record<string, unknown> = {};
	if (existsSync(path)) {
		try {
			file = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
		} catch (error) {
			throw new Error(`pi-websearch: cannot read ${path}: ${(error as Error).message}`);
		}
	}
	const pick = <T>(key: string, fallback: T): T =>
		file[key] === undefined ? fallback : (file[key] as T);
	return {
		category: pick('category', DEFAULTS.category),
		limit: pick('limit', DEFAULTS.limit),
		timeoutMs: pick('timeoutMs', DEFAULTS.timeoutMs),
		recipes: pick('recipes', DEFAULTS.recipes),
		engines: pick('engines', undefined),
		disabled: pick('disabled', DEFAULTS.disabled),
		mode: file.mode === 'all' || file.mode === 'first' ? file.mode : undefined,
		cacheTtlMs: pick('cacheTtlMs', DEFAULTS.cacheTtlMs),
		cacheMax: pick('cacheMax', DEFAULTS.cacheMax),
	};
}
