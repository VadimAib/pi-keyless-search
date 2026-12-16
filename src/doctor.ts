/**
 * `/websearch doctor` and `/websearch state clear`: the diagnostics a user
 * needs when a search misbehaves, without reading the source or the state file.
 * `doctor` reports the config in force, the engines, the persisted quotas and
 * parks; `--probe` also asks every enabled engine one question, which spends
 * one request per engine.
 */

import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {search} from './chain.js';
import {configPath, loadConfig} from './config.js';
import {QuotaStore, quotaPath} from './quota.js';
import {loadEngines} from './recipes.js';
import type {Engine} from './types.js';

/** A short, human-readable duration. */
function human(ms: number): string {
	if (ms <= 0) return 'now';
	const minutes = Math.ceil(ms / 60_000);
	if (minutes < 60) return `${minutes} min`;
	const hours = Math.ceil(minutes / 60);
	return hours < 48 ? `${hours} h` : `${Math.ceil(hours / 24)} days`;
}

function storeFor(config: ReturnType<typeof loadConfig>): QuotaStore | undefined {
	if (!config.quotaEnabled && !config.cooldownEnabled) return undefined;
	return new QuotaStore(config.quotaFile ?? quotaPath());
}

/** The quota an engine is held to: the config override wins over the recipe. */
function quotaOf(engine: Engine, overrides: Record<string, {limit: number; window: 'day' | 'month'}>): {limit: number; window: 'day' | 'month'} | undefined {
	return overrides[engine.name] ?? engine.quota;
}

export type DoctorOptions = {
	/** The folder pi runs in; a `pi-keyless-search.json` there is reported too. */
	cwd?: string;
	/** Ask every enabled engine one question (spends one request per engine). */
	probe?: boolean;
	/** Query for the probe. */
	query?: string;
};

/** The doctor report, one line per fact. */
export async function doctor(options: DoctorOptions = {}): Promise<string[]> {
	const config = loadConfig({cwd: options.cwd});
	const engines = loadEngines(config);
	const enabled = engines.filter((engine) => !engine.disabled);
	const globalPath = configPath();
	const lines = [
		`config: ${globalPath}${existsSync(globalPath) ? '' : ' (missing, defaults in force)'}`,
	];
	if (options.cwd) {
		const projectPath = join(options.cwd, 'pi-keyless-search.json');
		lines.push(`project config: ${projectPath}${existsSync(projectPath) ? '' : ' (missing)'}`);
	}
	lines.push(`engines: ${engines.length} (${enabled.length} enabled)`);
	lines.push(`enabled: ${enabled.map((engine) => `${engine.name}(${engine.category})`).join(' ')}`);

	const store = storeFor(config);
	if (!store) {
		lines.push('state: off (quotaEnabled and cooldownEnabled are both false)');
	} else {
		lines.push(`state: ${store.path}${existsSync(store.path) ? '' : ' (missing, nothing spent yet)'}`);
		const snapshot = store.snapshot();
		const quotas = Object.entries(snapshot.quotas).map(([name, entry]) => {
			const engine = engines.find((candidate) => candidate.name === name);
			const quota = engine ? quotaOf(engine, config.quota ?? {}) : undefined;
			const limit = quota ? `/${quota.limit}` : '';
			return `${name} ${entry.count}${limit} ${entry.window}, resets in ${human(entry.resetAt - Date.now())}`;
		});
		lines.push(`quotas: ${quotas.length ? quotas.join('; ') : 'none spent'}`);
		const parks = Object.entries(snapshot.cooldowns)
			.filter(([, until]) => until > Date.now())
			.map(([name, until]) => `${name} ${human(until - Date.now())}`);
		lines.push(`parked: ${parks.length ? parks.join('; ') : 'none'}`);
	}

	if (options.probe) {
		const query = options.query ?? 'linear b';
		lines.push(`probe (query "${query}"):`);
		const answers = await Promise.all(
			enabled.map(async (engine) => {
				try {
					const response = await search(engines, query, {
						engines: [engine.name],
						limit: 3,
						mode: 'first',
					});
					return `${engine.name}: ${response.results.length} results`;
				} catch (error) {
					return `${engine.name}: FAILED (${(error as Error).message})`;
				}
			}),
		);
		lines.push(...answers.map((answer) => `  ${answer}`));
	}
	return lines;
}

/** Delete the persisted state file; returns the report line. */
export function clearState(config: ReturnType<typeof loadConfig>): string {
	const store = storeFor(config);
	if (!store) return 'state: off, nothing to clear';
	return store.clear()
		? `state: cleared ${store.path}`
		: `state: nothing to clear (${store.path} does not exist)`;
}
