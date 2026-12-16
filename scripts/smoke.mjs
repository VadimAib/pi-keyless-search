/**
 * Smoke check: the real engines, the real network. Not part of `npm test`.
 * Build first: `npm run build`.
 *
 * `--check` (used by the scheduled workflow): fail when an enabled category
 * answers with zero results, unless a known-failure entry in
 * `scripts/smoke-known-failures.json` names the case and has not expired.
 *
 * `--engines devto,zenodo` runs only those engines (one case each) instead of
 * the default set; `--query "..."` overrides the query. Explicit engine cases
 * are informational: they never fail `--check`.
 */
import {readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {search} from '../dist/chain.js';
import {loadConfig} from '../dist/config.js';
import {loadEngines} from '../dist/recipes.js';

const CHECK = process.argv.includes('--check');

/** The value after `--name`, or undefined. */
function flag(name) {
	const index = process.argv.indexOf(name);
	return index === -1 ? undefined : process.argv[index + 1];
}

const onlyEngines = flag('--engines')
	?.split(',')
	.map((name) => name.trim())
	.filter(Boolean);
const query = flag('--query') ?? 'linear b';

const config = loadConfig();
const engines = loadEngines(config);
const enabled = engines.filter((engine) => !engine.disabled);
console.log(`engines: ${engines.length} (${enabled.length} enabled)`);
console.log(`enabled: ${enabled.map((engine) => `${engine.name}(${engine.category})`).join(' ')}`);

/**
 * Enabled categories: the cases a release must answer. Explicit engine cases
 * are informational (an opt-in engine degrading is not a release blocker).
 */
const cases = onlyEngines
	? onlyEngines.map((name) => ({engines: [name], query}))
	: [
			{category: 'web', query},
			{category: 'academic', query},
			{category: 'code', query: 'linear regression'},
			{category: 'reference', query: 'linear algebra'},
			{category: 'news', query},
			{category: 'media', query: 'linear'},
			{engines: ['europepmc'], query},
			{engines: ['zenodo'], query},
			{engines: ['doaj'], query},
		];

const labelOf = (testCase) =>
	testCase.engines ? `engines=${testCase.engines.join(',')}` : `category=${testCase.category}`;

const results = [];
for (const testCase of cases) {
	const label = labelOf(testCase);
	try {
		const response = await search(engines, testCase.query, {limit: 3, ...testCase});
		results.push({testCase, label, ok: response.results.length > 0, response});
		console.log(`\n${label} -> ${response.engines.join(', ')}: ${response.results.length} results`);
		for (const result of response.results) {
			console.log(`  - ${result.title.slice(0, 65)} | ${result.url.slice(0, 65)}`);
		}
		if (response.failures.length) {
			console.log(`  failed: ${response.failures.map((f) => `${f.engine}: ${f.reason}`).join('; ')}`);
		}
	} catch (error) {
		results.push({testCase, label, ok: false, error});
		console.log(`\n${label} -> ERROR: ${error.message}`);
	}
}

if (CHECK) {
	const failures = knownFailures();
	const now = Date.now();
	const checked = results.filter(({testCase}) => testCase.category);
	const broken = checked.filter(({testCase, label, ok}) => {
		if (ok) return false;
		const entry = failures.find(({case: known, untilMs}) => known === label && (now < untilMs || untilMs === undefined));
		if (entry) {
			console.log(`\n${label}: known failure until ${entry.until} (${entry.reason})`);
			return false;
		}
		return true;
	});
	// An expired entry is ignored by the filter above: the case is checked again.
	for (const entry of failures) {
		if (entry.untilMs && now >= entry.untilMs) {
			console.log(`${entry.case}: known-failure entry expired on ${entry.until}, it is checked again`);
		}
	}
	if (broken.length) {
		for (const {label, response, error} of broken) {
			const detail = response?.failures?.length
				? response.failures.map((f) => `${f.engine}: ${f.reason}`).join('; ')
				: error.message;
			console.error(`SMOKE FAILED: ${label} -> ${detail}`);
		}
		process.exitCode = 1;
	} else {
		console.log('\nsmoke check passed: no unexplained regression in the enabled categories');
	}
}

function knownFailures() {
	// The default file ships with the package; PI_KEYLESS_SEARCH_SMOKE_KNOWN_FAILURES
	// points elsewhere (tests, deployments).
	const override = process.env.PI_KEYLESS_SEARCH_SMOKE_KNOWN_FAILURES;
	const path = override ?? join(dirname(fileURLToPath(import.meta.url)), 'smoke-known-failures.json');
	let file;
	try {
		file = JSON.parse(readFileSync(path, 'utf8'));
	} catch {
		return [];
	}
	return (file.failures ?? []).map((entry) => ({
		...entry,
		untilMs: entry.until ? Date.parse(entry.until) : undefined,
	}));
}
