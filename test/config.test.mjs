import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {test} from 'node:test';
import {loadConfig, configPath} from '../dist/config.js';

function withConfigJson(value, fn) {
	const dir = mkdtempSync(join(tmpdir(), 'pi-keyless-search-config-'));
	const path = value === undefined ? join(dir, 'absent.json') : join(dir, 'config.json');
	if (value !== undefined) writeFileSync(path, value);
	const previous = process.env.PI_KEYLESS_SEARCH_CONFIG;
	process.env.PI_KEYLESS_SEARCH_CONFIG = path;
	try {
		return fn(path);
	} finally {
		if (previous === undefined) delete process.env.PI_KEYLESS_SEARCH_CONFIG;
		else process.env.PI_KEYLESS_SEARCH_CONFIG = previous;
	}
}

test('defaults apply when no config file exists', () => {
	withConfigJson(undefined, () => {
		const config = loadConfig();
		assert.equal(config.category, 'web');
		assert.equal(config.limit, 10);
		assert.equal(config.timeoutMs, 15_000);
		assert.deepEqual(config.recipes, []);
		assert.deepEqual(config.disabled, []);
		assert.equal(config.engines, undefined);
		assert.equal(config.mode, undefined);
		assert.equal(config.cacheTtlMs, 5 * 60_000);
		assert.equal(config.cacheMax, 100);
		assert.equal(config.pdfMaxPages, 20);
		assert.equal(config.maxChars, 30_000);
		assert.equal(config.quotaEnabled, true);
		assert.equal(config.cooldownEnabled, true);
		assert.equal(config.quotaFile, undefined);
		assert.equal(config.quota, undefined);
		assert.equal(config.minIntervalMs, undefined);
	});
});

test('a config file overrides the defaults', () => {
	withConfigJson(
		JSON.stringify({limit: 5, category: 'academic', recipes: ['/abs/r'], disabled: ['mwmbl'], mode: 'first', cacheTtlMs: 60_000, cacheMax: 7, engines: ['zenodo'], pdfMaxPages: 5, quotaEnabled: false, cooldownEnabled: false, quotaFile: 'd:\\q.json', quota: {mwmbl: {limit: 10, window: 'day'}}, minIntervalMs: {mwmbl: 2000}}),
		() => {
			const config = loadConfig();
			assert.equal(config.limit, 5);
			assert.equal(config.category, 'academic');
			assert.deepEqual(config.recipes, ['/abs/r']);
			assert.deepEqual(config.disabled, ['mwmbl']);
			assert.equal(config.mode, 'first');
			assert.equal(config.cacheTtlMs, 60_000);
			assert.equal(config.cacheMax, 7);
			assert.deepEqual(config.engines, ['zenodo']);
			assert.equal(config.pdfMaxPages, 5);
			assert.equal(config.quotaEnabled, false);
			assert.equal(config.cooldownEnabled, false);
			assert.equal(config.quotaFile, 'd:\\q.json');
			assert.deepEqual(config.quota, {mwmbl: {limit: 10, window: 'day'}});
			assert.deepEqual(config.minIntervalMs, {mwmbl: 2000});
		},
	);
});

test('unknown fields are dropped, including the retired searxngUrl', () => {
	withConfigJson(JSON.stringify({limit: 3, searxngUrl: 'http://searx.example/'}), () => {
		const config = loadConfig();
		assert.equal(config.limit, 3);
		assert.equal('searxngUrl' in config, false);
	});
});

test('a relative recipes path is resolved against the config file directory', () => {
	withConfigJson(JSON.stringify({recipes: ['./my-recipes']}), (path) => {
		const config = loadConfig();
		assert.deepEqual(config.recipes, [join(dirname(path), 'my-recipes')]);
	});
});

test('a pi-keyless-search.json in the project folder overrides the global config key by key', () => {
	withConfigJson(JSON.stringify({limit: 10, category: 'web', timeoutMs: 20_000}), () => {
		const project = mkdtempSync(join(tmpdir(), 'pi-keyless-search-project-'));
		writeFileSync(join(project, 'pi-keyless-search.json'), JSON.stringify({limit: 3, category: 'code'}));

		const config = loadConfig({cwd: project});
		assert.equal(config.limit, 3, 'the folder wins');
		assert.equal(config.category, 'code');
		assert.equal(config.timeoutMs, 20_000, 'keys the folder does not name stay global');
	});
});

test('a project recipes directory is resolved against the project folder', () => {
	withConfigJson(JSON.stringify({recipes: ['./global-recipes']}), (path) => {
		const project = mkdtempSync(join(tmpdir(), 'pi-keyless-search-project-'));
		writeFileSync(join(project, 'pi-keyless-search.json'), JSON.stringify({recipes: ['./project-recipes']}));

		const config = loadConfig({cwd: project});
		assert.deepEqual(config.recipes, [join(project, 'project-recipes')]);
		assert.notEqual(config.recipes[0], join(dirname(path), 'global-recipes'));
	});
});

test('without a cwd the project config is not read', () => {
	withConfigJson(JSON.stringify({limit: 10}), () => {
		const project = mkdtempSync(join(tmpdir(), 'pi-keyless-search-project-'));
		writeFileSync(join(project, 'pi-keyless-search.json'), JSON.stringify({limit: 1}));

		assert.equal(loadConfig().limit, 10);
	});
});

test('a corrupt project config is a named error', () => {
	withConfigJson(JSON.stringify({limit: 10}), () => {
		const project = mkdtempSync(join(tmpdir(), 'pi-keyless-search-project-'));
		const path = join(project, 'pi-keyless-search.json');
		writeFileSync(path, '{nope');

		assert.throws(
			() => loadConfig({cwd: project}),
			(error) => error.message.includes('cannot read') && error.message.includes(path),
		);
	});
});

test('an invalid mode falls back to the chain default', () => {
	withConfigJson(JSON.stringify({mode: 'everything'}), () => {
		const config = loadConfig();
		assert.equal(config.mode, undefined);
	});
});

test('corrupt JSON is a named error', () => {
	withConfigJson('{nope', (path) => {
		assert.throws(() => loadConfig(), (error) => error.message.includes('cannot read') && error.message.includes(path));
	});
});

test('default config path on non-Windows uses .config', () => {
	const path = configPath({platform: 'linux', env: {}});
	assert.match(path, /\.config[\\/]pi-keyless-search[\\/]config\.json$/);
});

test('default config path on macOS uses .config', () => {
	const path = configPath({platform: 'darwin', env: {}});
	assert.match(path, /\.config[\\/]pi-keyless-search[\\/]config\.json$/);
});

test('Windows config path uses APPDATA when set', () => {
	const path = configPath({platform: 'win32', env: {APPDATA: 'C:\\Users\\user\\AppData\\Roaming'}});
	assert.equal(path, 'C:\\Users\\user\\AppData\\Roaming\\pi-keyless-search\\config.json');
});

test('Windows config path falls back to LOCALAPPDATA when APPDATA is missing', () => {
	const path = configPath({platform: 'win32', env: {LOCALAPPDATA: 'C:\\Users\\user\\AppData\\Local'}});
	assert.equal(path, 'C:\\Users\\user\\AppData\\Local\\pi-keyless-search\\config.json');
});

test('Windows config path falls back to homedir when neither APPDATA nor LOCALAPPDATA is set', () => {
	const path = configPath({platform: 'win32', env: {}});
	assert.match(path, /pi-keyless-search[\\/]config\.json$/);
	assert.ok(!path.includes('.config'));
});

test('PI_KEYLESS_SEARCH_CONFIG overrides platform default', () => {
	const path = configPath({platform: 'win32', env: {PI_KEYLESS_SEARCH_CONFIG: 'C:\\custom\\config.json'}});
	assert.equal(path, 'C:\\custom\\config.json');
});
