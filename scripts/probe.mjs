/**
 * One-request probe of every recipe in recipes/core: works (results), or the
 * exact failure reason. Throwaway: used to re-verify docs/engines.md rows.
 * Build first: `npm run build`.
 *
 * `--engines devto,zenodo` probes only those engines instead of all of them.
 */
import {search} from '../dist/chain.js';
import {loadEngines} from '../dist/recipes.js';

/** The value after `--name`, or undefined. */
function flag(name) {
	const index = process.argv.indexOf(name);
	return index === -1 ? undefined : process.argv[index + 1];
}

const onlyEngines = flag('--engines')
	?.split(',')
	.map((name) => name.trim())
	.filter(Boolean);
const all = loadEngines({recipes: [], disabled: []});
const engines = onlyEngines
	? all.filter((engine) => onlyEngines.includes(engine.name))
	: all;

if (onlyEngines) {
	const known = new Set(all.map((engine) => engine.name));
	const unknown = onlyEngines.filter((name) => !known.has(name));
	if (unknown.length) {
		console.error(`probe: no such engine: ${unknown.join(', ')}`);
		process.exitCode = 1;
	}
}
const query = 'linear b';

for (const engine of engines) {
	try {
		const response = await search([engine], query, {
			engines: [engine.name],
			limit: 1,
		});
		const first = response.results[0];
		console.log(
			`${engine.name}\tWORKS\t${first ? `${first.title.slice(0, 40)} | ${first.url.slice(0, 50)}` : '0 results'}`,
		);
	} catch (error) {
		console.log(`${engine.name}\tFAILS\t${error.message.replace(/\n/g, ' ').slice(0, 160)}`);
	}
}
