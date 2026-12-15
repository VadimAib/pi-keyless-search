/**
 * One-request probe of every recipe in recipes/core: works (results), or the
 * exact failure reason. Throwaway: used to re-verify docs/engines.md rows.
 * Build first: `npm run build`.
 */
import {search} from '../dist/chain.js';
import {loadEngines} from '../dist/recipes.js';

const engines = loadEngines({recipes: [], disabled: []});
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
