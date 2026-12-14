import assert from 'node:assert/strict';
import {writeFileSync, mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {loadEngines} from '../dist/recipes.js';

test('an external recipe with the same name replaces the built-in', () => {
	const dir = mkdtempSync(join(tmpdir(), 'pi-websearch-recipes-'));
	writeFileSync(
		join(dir, 'github.json'),
		JSON.stringify({
			name: 'github',
			category: 'code',
			kind: 'json',
			url: 'https://example.org/replaced?q={query}',
			results: 'items',
			fields: {title: {path: 'title'}, url: {path: 'url'}},
		}),
	);

	const engines = loadEngines({recipes: [dir], disabled: []});
	const named = engines.filter((engine) => engine.name === 'github');
	assert.equal(named.length, 1);
	assert.equal(named[0].url, 'https://example.org/replaced?q={query}');
});

test('disabled names are left out of the loaded set', () => {
	const engines = loadEngines({recipes: [], disabled: ['mwmbl']});
	assert.equal(engines.some((engine) => engine.name === 'mwmbl'), false);
	assert.equal(engines.some((engine) => engine.name === 'crossref'), true);
});
