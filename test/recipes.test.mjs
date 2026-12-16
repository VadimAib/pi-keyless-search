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

test('the media category has an enabled engine', () => {
	const engines = loadEngines({recipes: [], disabled: []});
	assert.ok(engines.some((engine) => engine.category === 'media' && !engine.disabled));
});

test('the web category has two enabled engines, so one quota cannot kill it', () => {
	const engines = loadEngines({recipes: [], disabled: []});
	const web = engines.filter((engine) => engine.category === 'web' && !engine.disabled);
	assert.deepEqual(web.map((engine) => engine.name).sort(), ['mwmbl', 'wiby']);
});

function recipeDir(recipe) {
	const dir = mkdtempSync(join(tmpdir(), 'pi-websearch-recipes-'));
	writeFileSync(join(dir, 'bad.json'), JSON.stringify(recipe));
	return dir;
}

const BAD_BASE = {
	name: 'bad',
	category: 'web',
	kind: 'json',
	results: 'items',
	fields: {title: {path: 'title'}, url: {path: 'url'}},
};

test('a {tags} placeholder without queryStyle is refused at load', () => {
	const dir = recipeDir({...BAD_BASE, url: 'https://example.org/?{tags}'});
	assert.throws(() => loadEngines({recipes: [dir], disabled: []}), /\{tags\} needs "queryStyle"/);
});

test('queryStyle tags without a {tags} placeholder is refused at load', () => {
	const dir = recipeDir({...BAD_BASE, url: 'https://example.org/?q={query}', queryStyle: 'tags'});
	assert.throws(() => loadEngines({recipes: [dir], disabled: []}), /needs a \{tags\} placeholder/);
});

test('an unknown queryStyle is refused at load', () => {
	const dir = recipeDir({...BAD_BASE, url: 'https://example.org/?q={query}', queryStyle: 'tag'});
	assert.throws(() => loadEngines({recipes: [dir], disabled: []}), /unknown queryStyle/);
});
