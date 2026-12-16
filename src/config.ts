import {existsSync, readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, isAbsolute, join, resolve} from 'node:path';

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
	/** How many pages of a fetched PDF are read. Default 20, capped at 20. */
	pdfMaxPages: number;
	/** Read and reserve persisted per-engine quotas. Default true. */
	quotaEnabled: boolean;
	/** Persist a `Retry-After` park across restarts, even when quotas are off. Default true. */
	cooldownEnabled: boolean;
	/** Quota store file; default `%LOCALAPPDATA%` or `~/.cache` (see `quotaPath`). */
	quotaFile?: string;
	/** Per-engine quota overrides by recipe name. */
	quota?: Record<string, {limit: number; window: 'day' | 'month'}>;
	/** Per-engine minIntervalMs overrides by recipe name; win over the recipe field. */
	minIntervalMs?: Record<string, number>;
};

export const DEFAULTS: Config = {
	category: 'web',
	limit: 10,
	timeoutMs: 15_000,
	recipes: [],
	disabled: [],
	cacheTtlMs: 5 * 60_000,
	cacheMax: 100,
	pdfMaxPages: 20,
	quotaEnabled: true,
	cooldownEnabled: true,
};

/**
 * Resolve the config file path.
 *
 * Precedence:
 * 1. `PI_WEBSEARCH_CONFIG` env var (override for tests and deployments).
 * 2. Windows: `%APPDATA%\pi-websearch\config.json` (falls back to `%LOCALAPPDATA%`,
 *    then the user profile home directory).
 * 3. Other platforms: `~/.config/pi-websearch/config.json`.
 *
 * `platform` and `env` are injected for testing; they default to the real process.
 */
export function configPath(options: {
	platform?: string;
	env?: Record<string, string>;
} = {}): string {
	const {platform = process.platform, env = process.env} = options;
	if (env.PI_WEBSEARCH_CONFIG) return env.PI_WEBSEARCH_CONFIG;
	if (platform === 'win32') {
		const appData = env.APPDATA;
		if (appData) return join(appData, 'pi-websearch', 'config.json');
		return join(env.LOCALAPPDATA ?? homedir(), 'pi-websearch', 'config.json');
	}
	return join(homedir(), '.config', 'pi-websearch', 'config.json');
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
	// A relative recipe directory is relative to the config file, not the cwd,
	// so the same config points at the same recipes from any launch directory.
	const recipes = pick<string[]>('recipes', DEFAULTS.recipes).map((dir) =>
		isAbsolute(dir) ? dir : resolve(dirname(path), dir),
	);
	return {
		category: pick('category', DEFAULTS.category),
		limit: pick('limit', DEFAULTS.limit),
		timeoutMs: pick('timeoutMs', DEFAULTS.timeoutMs),
		recipes,
		engines: pick('engines', undefined),
		disabled: pick('disabled', DEFAULTS.disabled),
		mode: file.mode === 'all' || file.mode === 'first' ? file.mode : undefined,
		cacheTtlMs: pick('cacheTtlMs', DEFAULTS.cacheTtlMs),
		cacheMax: pick('cacheMax', DEFAULTS.cacheMax),
		pdfMaxPages: pick('pdfMaxPages', DEFAULTS.pdfMaxPages),
		quotaEnabled: typeof file.quotaEnabled === 'boolean' ? file.quotaEnabled : DEFAULTS.quotaEnabled,
		cooldownEnabled:
			typeof file.cooldownEnabled === 'boolean' ? file.cooldownEnabled : DEFAULTS.cooldownEnabled,
		quotaFile: pick('quotaFile', undefined),
		quota: pick('quota', undefined),
		minIntervalMs: pick('minIntervalMs', undefined),
	};
}
