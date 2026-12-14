/**
 * Smoke check: the real engines, the real network. Not part of `npm test`.
 * Build first: `npm run build`.
 */
import {search} from '../dist/chain.js';
import {loadConfig} from '../dist/config.js';
import {loadEngines} from '../dist/recipes.js';

const config = loadConfig();
const engines = loadEngines(config);
const enabled = engines.filter((engine) => !engine.disabled);
console.log(`engines: ${engines.length} (${enabled.length} enabled)`);
console.log(`enabled: ${enabled.map((engine) => `${engine.name}(${engine.category})`).join(' ')}`);

const cases = [
	{category: 'web', query: 'linear b'},
	{category: 'academic', query: 'linear b'},
	{category: 'code', query: 'linear regression'},
	{category: 'reference', query: 'linear algebra'},
	{category: 'news', query: 'linear b'},
	{engines: ['zenodo'], query: 'linear b'},
	{engines: ['openverse'], query: 'linear'},
	{engines: ['doaj'], query: 'linear b'},
];

for (const testCase of cases) {
	const label = testCase.engines ? `engines=${testCase.engines.join(',')}` : `category=${testCase.category}`;
	try {
		const response = await search(engines, testCase.query, {limit: 3, ...testCase});
		console.log(`\n${label} -> ${response.engines.join(', ')}: ${response.results.length} results`);
		for (const result of response.results) {
			console.log(`  - ${result.title.slice(0, 65)} | ${result.url.slice(0, 65)}`);
		}
		if (response.failures.length) {
			console.log(`  failed: ${response.failures.map((f) => `${f.engine}: ${f.reason}`).join('; ')}`);
		}
	} catch (error) {
		console.log(`\n${label} -> ERROR: ${error.message}`);
	}
}
