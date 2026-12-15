import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

/**
 * The `--check` failure path, exercised without a network: a config that
 * disables every engine makes each enabled category fail, so the check is
 * decided entirely by the known-failures list (a temp file, pointed at by
 * PI_WEBSEARCH_SMOKE_KNOWN_FAILURES, never the repo one).
 */
const CATEGORIES = ['web', 'academic', 'code', 'reference', 'news'];

function runCheck(dir) {
	return new Promise((resolve) => {
		const env = {
			...process.env,
			PI_WEBSEARCH_CONFIG: join(dir, 'config.json'),
			PI_WEBSEARCH_SMOKE_KNOWN_FAILURES: join(dir, 'known.json'),
		};
		execFile(process.execPath, ['scripts/smoke.mjs', '--check'], {env}, (error, stdout, stderr) => {
			resolve({status: error ? error.code : 0, stdout, stderr, output: `${stdout}${stderr}`});
		});
	});
}

function fixture(dir) {
	// Disable the built-ins by name; external recipe dirs are not configured.
	writeFileSync(
		join(dir, 'config.json'),
		JSON.stringify({
			disabled: [
				'crossref', 'europepmc', 'cyberleninka', 'github', 'npm', 'stackexchange',
				'openlibrary', 'hn', 'mwmbl', 'zenodo', 'openverse', 'doaj', 'devto',
				'archive', 'gitlab', 'huggingface', 'nuget', 'packagist', 'rubygems', 'dockerhub',
			],
		}),
	);
}

test('--check exits 1 when an enabled category has no results and no known failure', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'pi-websearch-smoke-'));
	fixture(dir);
	writeFileSync(join(dir, 'known.json'), JSON.stringify({failures: []}));

	const result = await runCheck(dir);
	assert.equal(result.status, 1, result.output);
	for (const category of CATEGORIES) {
		assert.match(result.output, new RegExp(`SMOKE FAILED: category=${category}`));
	}
});

test('--check exits 0 while every failing category has an unexpired known failure', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'pi-websearch-smoke-'));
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
	const dir = mkdtempSync(join(tmpdir(), 'pi-websearch-smoke-'));
	fixture(dir);
	// Four of the five categories are covered; `news` has an expired entry.
	writeFileSync(
		join(dir, 'known.json'),
		JSON.stringify({
			failures: [
				...CATEGORIES.slice(0, 4).map((category) => ({case: `category=${category}`, until: '2030-01-01', reason: 'offline test'})),
				{case: 'category=news', until: '2020-01-01', reason: 'stale'},
			],
		}),
	);

	const result = await runCheck(dir);
	assert.equal(result.status, 1, result.output);
	assert.match(result.output, /SMOKE FAILED: category=news/);
	assert.match(result.output, /known-failure entry expired on 2020-01-01/);
});
