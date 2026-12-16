import assert from 'node:assert/strict';
import {writeFileSync, mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {loadEngines} from '../dist/recipes.js';

test('an external recipe with the same name replaces the built-in', () => {
	const dir = mkdtempSync(join(tmpdir(), 'pi-keyless-search-recipes-'));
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

test('the web category has several enabled engines, so one spent quota cannot kill it', () => {
	const engines = loadEngines({recipes: [], disabled: []});
	const web = engines.filter((engine) => engine.category === 'web' && !engine.disabled);
	assert.deepEqual(
		web.map((engine) => engine.name).sort(),
		['duckduckgo', 'duckduckgo-de', 'duckduckgo-es', 'duckduckgo-fr', 'duckduckgo-ru', 'mwmbl', 'pro-linux-de', 'qiita-com', 't3n-de', 'wiby'],
	);
});

test('every new language recipe declares its languages', () => {
	const engines = loadEngines({recipes: [], disabled: []});
	const expected = {
		'wikipedia-ru': ['ru'],
		'wikipedia-ja': ['ja'],
		'wikipedia-zh': ['zh'],
		'wikipedia-de': ['de'],
		'wikipedia-fr': ['fr'],
		'wikipedia-es': ['es'],
		'duckduckgo-ru': ['ru'],
		'duckduckgo-de': ['de'],
		'duckduckgo-fr': ['fr'],
		'duckduckgo-es': ['es'],
		'baidu-baike': ['zh'],
		hudong: ['zh'],
		cnblogs: ['zh'],
		oschina: ['zh'],
		'infoq-cn': ['zh'],
		coolshell: ['zh'],
		ruanyifeng: ['zh'],
		'51cto': ['zh'],
		v2ex: ['zh'],
		segmentfault: ['zh'],
		'qiita-com': ['ja'],
		'zenn-dev': ['ja'],
		'heise-de': ['de'],
		'golem-de': ['de'],
		'developpez-com': ['fr'],
		'01net-com': ['fr'],
		'barrapunto-com': ['es'],
		'meneame-net': ['es'],
		'4pda-ru': ['ru'],
		'habr-com': ['ru'],
		't3n-de': ['de'],
		'pro-linux-de': ['de'],
	};
	for (const [name, langs] of Object.entries(expected)) {
		const engine = engines.find((engine) => engine.name === name);
		assert.ok(engine, `${name} recipe loads`);
		assert.deepEqual(engine.languages, langs, `${name}: languages`);
	}
});

test('the hatena recipe loads as opt-in Japanese web engine', () => {
	const engines = loadEngines({recipes: [], disabled: []});
	const hatena = engines.find((engine) => engine.name === 'hatena');
	assert.ok(hatena, 'hatena recipe loads');
	assert.equal(hatena.category, 'web');
	assert.equal(hatena.kind, 'html');
	assert.equal(hatena.url, 'https://b.hatena.ne.jp/search?q={query}');
	assert.equal(hatena.disabled, true);
	assert.deepEqual(hatena.languages, ['ja']);
	assert.equal(hatena.item, '.search-result-item');
});

function recipeDir(recipe) {
	const dir = mkdtempSync(join(tmpdir(), 'pi-keyless-search-recipes-'));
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

test('a {since} placeholder is refused at load: a date range is a dateFilter, not a placeholder', () => {
	const dir = recipeDir({...BAD_BASE, url: 'https://example.org/?q={query}&from={since}'});
	assert.throws(() => loadEngines({recipes: [dir], disabled: []}), /\{since}\/\{until} are not placeholders/);
});

test('a {page} placeholder without paging is refused at load', () => {
	const dir = recipeDir({...BAD_BASE, url: 'https://example.org/?q={query}&page={page}'});
	assert.throws(() => loadEngines({recipes: [dir], disabled: []}), /\{page\} needs "paging"/);
});

test('paging without a {page} placeholder is refused at load', () => {
	const dir = recipeDir({...BAD_BASE, url: 'https://example.org/?q={query}', paging: {}});
	assert.throws(() => loadEngines({recipes: [dir], disabled: []}), /"paging" needs a \{page\} placeholder/);
});

test('a dateFilter entry with neither param+value nor query is refused at load', () => {
	const dir = recipeDir({
		...BAD_BASE,
		url: 'https://example.org/?q={query}',
		dateFilter: {since: {}},
	});
	assert.throws(() => loadEngines({recipes: [dir], disabled: []}), /dateFilter.since needs either/);
});

test('a dateFilter entry with both a url parameter and a query suffix is refused at load', () => {
	const dir = recipeDir({
		...BAD_BASE,
		url: 'https://example.org/?q={query}',
		dateFilter: {since: {param: 'from', value: '{value}', query: ' pushed:>{value}'}},
	});
	assert.throws(() => loadEngines({recipes: [dir], disabled: []}), /not both/);
});

test('a sort.dateUrl without a query placeholder is refused at load', () => {
	const dir = recipeDir({
		...BAD_BASE,
		url: 'https://example.org/?q={query}',
		sort: {dateUrl: 'https://example.org/dated'},
	});
	assert.throws(
		() => loadEngines({recipes: [dir], disabled: []}),
		/needs a \{query\} or \{tags\} placeholder/,
	);
});

test('a sort with both a fragment and an endpoint is refused at load', () => {
	const dir = recipeDir({
		...BAD_BASE,
		url: 'https://example.org/?q={query}',
		sort: {date: 'sort=date', dateUrl: 'https://example.org/dated?q={query}'},
	});
	assert.throws(() => loadEngines({recipes: [dir], disabled: []}), /not both/);
});

test('every built-in recipe loads, and its filters are declared consistently', () => {
	const engines = loadEngines({recipes: [], disabled: []});
	assert.ok(engines.length > 0);
	for (const engine of engines) {
		const templates = [engine.url ?? '', engine.body ?? '', engine.sort?.dateUrl ?? ''];
		const declares = (placeholder) => templates.some((template) => template.includes(placeholder));
		assert.equal(declares('{page}'), engine.paging !== undefined, `${engine.name}: {page} vs paging`);
		// A date filter may live in the query text instead of the url, so the
		// placeholder is not required — but a declared one must be filled.
		for (const [name, filter] of Object.entries(engine.dateFilter ?? {})) {
			const isUrl = typeof filter.param === 'string';
			const isQuery = typeof filter.query === 'string';
			assert.equal(isUrl !== isQuery, true, `${engine.name}: dateFilter.${name} is one form`);
			if (isUrl) {
				assert.ok(
					filter.value.includes('{value}') || filter.value.includes('{unix}'),
					`${engine.name}: dateFilter.${name} is filled from the date`,
				);
			}
		}
	}
});
