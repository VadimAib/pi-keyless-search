import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {loadConfig} from '../dist/config.js';
import {clearState, doctor} from '../dist/doctor.js';

/** A temp config plus a temp state file, restored after the test. */
function withState(config, state, fn) {
	const dir = mkdtempSync(join(tmpdir(), 'pi-keyless-search-doctor-'));
	const configPath = join(dir, 'config.json');
	const statePath = join(dir, 'quota.json');
	writeFileSync(configPath, JSON.stringify(config));
	if (state !== undefined) writeFileSync(statePath, JSON.stringify(state));
	const previous = {
		config: process.env.PI_KEYLESS_SEARCH_CONFIG,
		state: process.env.PI_KEYLESS_SEARCH_STATE,
	};
	process.env.PI_KEYLESS_SEARCH_CONFIG = configPath;
	process.env.PI_KEYLESS_SEARCH_STATE = statePath;
	try {
		return fn({configPath, statePath});
	} finally {
		for (const [key, value] of [
			['PI_KEYLESS_SEARCH_CONFIG', previous.config],
			['PI_KEYLESS_SEARCH_STATE', previous.state],
		]) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

test('doctor reports the config, the engines and an empty state', async () => {
	await withState({disabled: []}, undefined, async ({configPath}) => {
		const lines = await doctor();
		const report = lines.join('\n');
		assert.match(report, new RegExp(`config: ${configPath.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}`));
		assert.match(report, /engines: \d+ \(\d+ enabled\)/);
		assert.match(report, /enabled: .*mwmbl\(web\)/);
		assert.match(report, /quotas: none spent/);
		assert.match(report, /parked: none/);
	});
});

test('doctor reports a spent quota and an active park', async () => {
	const now = Date.now();
	const state = {
		version: 2,
		quotas: {mwmbl: {window: 'month', count: 5, resetAt: now + 86_400_000}},
		cooldowns: {github: now + 60_000, expired: now - 1_000},
	};
	await withState({disabled: []}, state, async () => {
		const report = (await doctor()).join('\n');
		assert.match(report, /mwmbl 5\/1000 month, resets in \d+ (min|h|days)/);
		assert.match(report, /parked: github \d+ min/);
		assert.doesNotMatch(report, /expired/, 'an expired park is not reported');
	});
});

test('doctor says the state is off when both features are disabled', async () => {
	await withState({disabled: [], quotaEnabled: false, cooldownEnabled: false}, undefined, async () => {
		const report = (await doctor()).join('\n');
		assert.match(report, /state: off/);
		assert.doesNotMatch(report, /quotas:/);
	});
});

test('doctor reports the project config when a cwd is given', async () => {
	await withState({disabled: []}, undefined, async () => {
		const project = mkdtempSync(join(tmpdir(), 'pi-keyless-search-project-'));
		writeFileSync(join(project, 'pi-keyless-search.json'), JSON.stringify({limit: 3}));
		const report = (await doctor({cwd: project})).join('\n');
		assert.match(report, /project config: .*pi-keyless-search\.json$/m);
	});
});

test('state clear deletes the state file and says so', async () => {
	await withState(
		{disabled: []},
		{version: 2, quotas: {mwmbl: {window: 'month', count: 5, resetAt: Date.now() + 86_400_000}}, cooldowns: {}},
		async ({statePath}) => {
			assert.equal(existsSync(statePath), true);
			const line = clearState(loadConfig());
			assert.match(line, /^state: cleared /);
			assert.equal(existsSync(statePath), false);
			assert.match(clearState(loadConfig()), /nothing to clear/);
		},
	);
});
