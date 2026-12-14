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
	/** A SearXNG instance to use instead of the built-in engines. */
	searxngUrl?: string;
};

export const DEFAULTS: Config = {
	category: 'web',
	limit: 10,
	timeoutMs: 15_000,
	recipes: [],
	disabled: [],
};

export function configPath(): string {
	return process.env.PI_WEBSEARCH_CONFIG ?? join(homedir(), '.config', 'pi-websearch', 'config.json');
}

export function loadConfig(): Config {
	const path = configPath();
	let file: Partial<Config> = {};
	if (existsSync(path)) {
		try {
			file = JSON.parse(readFileSync(path, 'utf8')) as Partial<Config>;
		} catch (error) {
			throw new Error(`pi-websearch: cannot read ${path}: ${(error as Error).message}`);
		}
	}
	return {
		...DEFAULTS,
		...file,
		recipes: file.recipes ?? DEFAULTS.recipes,
		disabled: file.disabled ?? DEFAULTS.disabled,
		searxngUrl: process.env.SEARXNG_URL ?? file.searxngUrl,
	};
}
