import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdirSync, mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {loadEngines} from '../dist/recipes.js';
import {withServer} from './helpers/server.mjs';

/**
 * The `--check` failure path, exercised without a network: a config that
 * disables every engine makes each enabled category fail, so the check is
 * decided entirely by the known-failures list (a temp file, pointed at by
 * PI_KEYLESS_SEARCH_SMOKE_KNOWN_FAILURES, never the repo one).
 */
const CATEGORIES = ['web', 'academic', 'code', 'reference', 'news', 'media'];

function runSmoke(dir, args) {
	return new Promise((resolve) => {
		const env = {
			...process.env,
			PI_KEYLESS_SEARCH_CONFIG: join(dir, 'config.json'),
			PI_KEYLESS_SEARCH_SMOKE_KNOWN_FAILURES: join(dir, 'known.json'),
		};
		execFile(process.execPath, ['scripts/smoke.mjs', ...args], {env}, (error, stdout, stderr) => {
			resolve({status: error ? error.code : 0, stdout, stderr, output: `${stdout}${stderr}`});
		});
	});
}

function runCheck(dir) {
	return runSmoke(dir, ['--check']);
}

function fixture(dir) {
	// Disable every built-in engine by name, so no case can reach the network.
	// The list is read from the catalogue, not hard-coded: a new engine must not
	// turn this offline test into a live one.
	const all = loadEngines({recipes: [], disabled: []}).map((engine) => engine.name);
	writeFileSync(join(dir, 'config.json'), JSON.stringify({disabled: all}));
}

test('--check exits 1 when an enabled category has no results and no known failure', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'pi-keyless-search-smoke-'));
	fixture(dir);
	writeFileSync(join(dir, 'known.json'), JSON.stringify({failures: []}));

	const result = await runCheck(dir);
	assert.equal(result.status, 1, result.output);
	for (const category of CATEGORIES) {
		assert.match(result.output, new RegExp(`SMOKE FAILED: category=${category}`));
	}
});

test('--check exits 0 while every failing category has an unexpired known failure', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'pi-keyless-search-smoke-'));
	fixture(dir);
	writeFileSync(
		join(dir, 'known.json'),
		JSON.stringify({failures: CATEGORIES.map((category) => ({case: `category=${category}`, until: '2030-01-01', reason: 'offline test'}))}),
	);

	const result = await runCheck(dir);
	assert.equal(result.status, 0, result.output);
	for (const category of CATEGORIES) {
		assert.match(result.output, new RegExp(`category=${category}: known failure until 2030-01-01`));
	}
});

test('an expired known failure is ignored and the category is checked again', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'pi-keyless-search-smoke-'));
	fixture(dir);
	// Every category is covered except `news`, which has an expired entry.
	writeFileSync(
		join(dir, 'known.json'),
		JSON.stringify({
			failures: [
				...CATEGORIES.filter((category) => category !== 'news').map((category) => ({case: `category=${category}`, until: '2030-01-01', reason: 'offline test'})),
				{case: 'category=news', until: '2020-01-01', reason: 'stale'},
			],
		}),
	);

	const result = await runCheck(dir);
	assert.equal(result.status, 1, result.output);
	assert.match(result.output, /SMOKE FAILED: category=news/);
	assert.match(result.output, /known-failure entry expired on 2020-01-01/);
});

test('--engines runs only the named engine, against its recipe', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'pi-keyless-search-smoke-'));
	const recipes = join(dir, 'recipes');
	mkdirSync(recipes, {recursive: true});
	writeFileSync(join(dir, 'known.json'), JSON.stringify({failures: []}));

	await withServer({}, async (server) => {
		// An external recipe replaces the built-in devto and points at the fixture.
		writeFileSync(
			join(dir, 'config.json'),
			JSON.stringify({recipes: [recipes]}),
		);
		writeFileSync(
			join(recipes, 'devto.json'),
			JSON.stringify({
				name: 'devto',
				category: 'news',
				kind: 'json',
				url: `${server.base}/items.json?{tags}`,
				queryStyle: 'tags',
				results: 'items',
				fields: {title: {path: 'title'}, url: {path: 'url'}},
			}),
		);

		const result = await runSmoke(dir, ['--engines', 'devto']);

		assert.equal(result.status, 0, result.output);
		assert.match(result.output, /engines=devto -> devto: 3 results/);
		assert.deepEqual(server.requests[0].query.getAll('tag'), ['linear', 'b']);
	});
});
