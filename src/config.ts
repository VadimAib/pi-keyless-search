import {existsSync, readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, isAbsolute, join, posix, resolve, win32} from 'node:path';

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
	/** Cap on the text `web_fetch` returns, in characters. Default 30 000. */
	maxChars: number;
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
	/** Default language filter (ISO 639-1); keeps only engines that declare it. */
	lang?: string;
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
	maxChars: 30_000,
	quotaEnabled: true,
	cooldownEnabled: true,
};

/**
 * Resolve the config file path.
 *
 * Precedence:
 * 1. `PI_KEYLESS_SEARCH_CONFIG` env var (override for tests and deployments).
 * 2. Windows: `%APPDATA%\pi-keyless-search\config.json` (falls back to `%LOCALAPPDATA%`,
 *    then the user profile home directory).
 * 3. Other platforms: `~/.config/pi-keyless-search/config.json`.
 *
 * `platform` and `env` are injected for testing; they default to the real process.
 */
export function configPath(options: {
	platform?: string;
	env?: Record<string, string>;
} = {}): string {
	const {platform = process.platform, env = process.env} = options;
	// Join with the target platform's separator: a 'win32' path must carry
	// backslashes even when a test runs the code on Linux.
	const joinFor = platform === 'win32' ? win32.join : posix.join;
	if (env.PI_KEYLESS_SEARCH_CONFIG) return env.PI_KEYLESS_SEARCH_CONFIG;
	if (platform === 'win32') {
		const appData = env.APPDATA;
		if (appData) return joinFor(appData, 'pi-keyless-search', 'config.json');
		return joinFor(env.LOCALAPPDATA ?? homedir(), 'pi-keyless-search', 'config.json');
	}
	return joinFor(homedir(), '.config', 'pi-keyless-search', 'config.json');
}

/**
 * Read one config file. A missing file is an empty object; a broken one is an
 * error that names the path.
 */
function readConfigFile(path: string): Record<string, unknown> {
	if (!existsSync(path)) return {};
	try {
		return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
	} catch (error) {
		throw new Error(`pi-keyless-search: cannot read ${path}: ${(error as Error).message}`);
	}
}

/** A recipe directory relative to the config file that named it. */
function resolveRecipes(dirs: string[] | undefined, configDir: string): string[] {
	return (dirs ?? []).map((dir) => (isAbsolute(dir) ? dir : resolve(configDir, dir)));
}

/**
 * Load the config: the global file, then a `pi-keyless-search.json` in `cwd` on top
 * of it, key by key. The folder file wins where it names a key, so a project
 * can pin its own engines or limits without touching the global config. A
 * relative `recipes` directory is resolved against the file that named it.
 *
 * `cwd` is the folder pi runs in; the caller passes it only when the project
 * is trusted, since a folder config can point recipes at any host.
 */
export function loadConfig(options: {cwd?: string} = {}): Config {
	const globalPath = configPath();
	const globalFile = readConfigFile(globalPath);
	const projectPath = options.cwd ? join(options.cwd, 'pi-keyless-search.json') : undefined;
	const projectFile = projectPath ? readConfigFile(projectPath) : {};
	const file = {...globalFile, ...projectFile};
	const recipes = projectFile.recipes !== undefined
		? resolveRecipes(projectFile.recipes as string[], dirname(projectPath as string))
		: resolveRecipes(globalFile.recipes as string[] | undefined, dirname(globalPath));
	const pick = <T>(key: string, fallback: T): T =>
		file[key] === undefined ? fallback : (file[key] as T);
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
		maxChars: pick('maxChars', DEFAULTS.maxChars),
		quotaEnabled: typeof file.quotaEnabled === 'boolean' ? file.quotaEnabled : DEFAULTS.quotaEnabled,
		cooldownEnabled:
			typeof file.cooldownEnabled === 'boolean' ? file.cooldownEnabled : DEFAULTS.cooldownEnabled,
		quotaFile: pick('quotaFile', undefined),
		quota: pick('quota', undefined),
		minIntervalMs: pick('minIntervalMs', undefined),
		lang: pick('lang', undefined),
	};
}
