import assert from 'node:assert/strict';
import {mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import ext from '../dist/index.js';
import {withServer} from './helpers/server.mjs';

const FIXTURE_ITEMS = [
	{title: 'First <b>hit</b>', url: 'https://example.com/first', snippet: 'A & B'},
	{title: 'Second hit', url: 'https://example.com/second'},
];

/**
 * Point the extension at a fixture server through the real config and
 * recipe-catalog mechanism: a temp config names a temp recipe directory, and
 * the recipe's URL points at the local server.
 */
async function toolAgainst(base) {
	const dir = mkdtempSync(join(tmpdir(), 'pi-keyless-search-test-'));
	const recipeDir = join(dir, 'recipes');
	const configDir = join(dir, 'config');
	writeFileSync(join(dir, 'fixture.json'), JSON.stringify({
		name: 'fixture',
		category: 'web',
		kind: 'json',
		url: `${base}/items.json?q={query}`,
		results: 'items',
		fields: {
			title: {path: 'title'},
			url: {path: 'url'},
			snippet: {path: 'snippet'},
		},
	}));
	// A recipe catalogue is a directory of .json recipes.
	const fs = await import('node:fs');
	fs.mkdirSync(recipeDir);
	fs.mkdirSync(configDir);
	fs.copyFileSync(join(dir, 'fixture.json'), join(recipeDir, 'fixture.json'));
	const configPath = join(configDir, 'config.json');
	writeFileSync(configPath, JSON.stringify({recipes: [recipeDir], limit: 2}));
	process.env.PI_KEYLESS_SEARCH_CONFIG = configPath;

	const tools = [];
	ext({registerTool: (definition) => tools.push(definition)});
	return {webSearch: tools.find((tool) => tool.name === 'web_search')};
}

test('tools register with prompt guidance that names the tool', () => {
	const tools = [];
	ext({registerTool: (definition) => tools.push(definition)});

	const webSearch = tools.find((tool) => tool.name === 'web_search');
	const webFetch = tools.find((tool) => tool.name === 'web_fetch');

	assert.ok(webSearch.promptSnippet, 'web_search has a promptSnippet');
	assert.ok(webSearch.promptGuidelines?.length, 'web_search has guidelines');
	for (const line of webSearch.promptGuidelines ?? []) {
		assert.ok(line.includes('web_search'), `guideline names its tool: ${line}`);
	}
	assert.ok(webFetch.promptSnippet, 'web_fetch has a promptSnippet');
	for (const line of webFetch.promptGuidelines ?? []) {
		assert.ok(line.includes('web_fetch'), `guideline names its tool: ${line}`);
	}
	assert.deepEqual(Object.keys(webSearch.parameters.properties), [
		'query',
		'category',
		'engines',
		'limit',
		'mode',
		'since',
		'until',
		'page',
		'sort',
	]);
});

test('a repeated query is answered from the cache, not the network', async () => {
	await withServer({routes: {'/items.json': {body: JSON.stringify({items: FIXTURE_ITEMS})}}}, async (server) => {
		const {webSearch} = await toolAgainst(server.base);

		const first = await webSearch.execute('1', {query: 'linear b', engines: ['fixture']});
		assert.equal(first.details.cached, undefined);
		assert.equal(first.details.count, 2);
		assert.equal(first.details.engines[0], 'fixture');
		assert.match(first.content[0].text, /First hit/);
		const hits = server.requests.length;
		assert.equal(hits, 1);

		const second = await webSearch.execute('2', {query: 'linear b', engines: ['fixture']});
		assert.equal(second.details.cached, true);
		assert.equal(server.requests.length, hits); // no second network hit
	});
	delete process.env.PI_KEYLESS_SEARCH_CONFIG;
});

test('a different limit is a different cache entry', async () => {
	await withServer({routes: {'/items.json': {body: JSON.stringify({items: FIXTURE_ITEMS})}}}, async (server) => {
		const {webSearch} = await toolAgainst(server.base);

		await webSearch.execute('1', {query: 'linear b', engines: ['fixture'], limit: 2});
		const hits = server.requests.length;
		const third = await webSearch.execute('2', {query: 'linear b', engines: ['fixture'], limit: 1});
		assert.equal(third.details.cached, undefined);
		assert.equal(third.details.count, 1);
		assert.equal(server.requests.length, hits + 1);
	});
	delete process.env.PI_KEYLESS_SEARCH_CONFIG;
});

test('skipped items are reported in web_search details', async () => {
	await withServer({routes: {'/items.json': {body: JSON.stringify({items: [
		{title: 'has url', url: 'https://example.com/has-url'},
		{title: 'no url'},
	]})}}}, async (server) => {
		const {webSearch} = await toolAgainst(server.base);

		const result = await webSearch.execute('1', {query: 'skipped query', engines: ['fixture']});
		assert.equal(result.details.count, 1);
		assert.equal(result.details.skipped, 1);
		assert.match(result.content[0].text, /has url/);
	});
	delete process.env.PI_KEYLESS_SEARCH_CONFIG;
});

test('an empty answer reads as No results, with no failures', async () => {
	await withServer({routes: {'/items.json': {body: JSON.stringify({items: []})}}}, async (server) => {
		const {webSearch} = await toolAgainst(server.base);

		const result = await webSearch.execute('1', {query: 'empty query', engines: ['fixture']});
		assert.equal(result.content[0].text, 'No results.');
		assert.equal(result.details.count, 0);
		assert.deepEqual(result.details.failures, []);
	});
	delete process.env.PI_KEYLESS_SEARCH_CONFIG;
});


test('a CJK query with no results gets a hint to rephrase in English', async () => {
	await withServer({routes: {'/items.json': {body: JSON.stringify({items: []})}}}, async (server) => {
		const {webSearch} = await toolAgainst(server.base);

		const result = await webSearch.execute('1', {query: 'ドキュメント 設計', engines: ['fixture']});
		assert.match(
			result.content[0].text,
			/^No results\.\n\nHint: your query is in Chinese, Japanese or Korean/,
		);
	});
	delete process.env.PI_KEYLESS_SEARCH_CONFIG;
	});

test('a Russian query with only en engines gets a language hint', async () => {
	await withServer({routes: {'/items.json': {body: JSON.stringify({items: []})}}}, async (server) => {
		const {webSearch} = await toolAgainst(server.base);

		const result = await webSearch.execute('1', {
			query: 'документация после реализации',
			engines: ['fixture'],
		});
		assert.match(
			result.content[0].text,
			/^No results\.\n\nHint: your query is in Russian/,
		);
	});
	delete process.env.PI_KEYLESS_SEARCH_CONFIG;
	});

test('a corrupt config is an error result with details.ok false', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'pi-keyless-search-test-'));
	const path = join(dir, 'config.json');
	writeFileSync(path, '{nope');
	process.env.PI_KEYLESS_SEARCH_CONFIG = path;

	const tools = [];
	ext({registerTool: (definition) => tools.push(definition)});
	const webSearch = tools.find((tool) => tool.name === 'web_search');

	const result = await webSearch.execute('1', {query: 'x'});
	assert.equal(result.isError, true);
	assert.equal(result.details.ok, false);
	assert.match(result.content[0].text, /^web_search: .*cannot read/);
	delete process.env.PI_KEYLESS_SEARCH_CONFIG;
});

test('an engine failure is an error result, not a successful answer', async () => {
	await withServer({routes: {'/items.json': {status: 500, body: 'boom'}}}, async (server) => {
		const {webSearch} = await toolAgainst(server.base);

		const result = await webSearch.execute('1', {query: 'broken query', engines: ['fixture']});
		assert.equal(result.isError, true);
		assert.equal(result.details.ok, false);
		assert.match(result.content[0].text, /^web_search: every engine failed/);
	});
	delete process.env.PI_KEYLESS_SEARCH_CONFIG;
});

test('a successful search is marked ok', async () => {
	await withServer({routes: {'/items.json': {body: JSON.stringify({items: FIXTURE_ITEMS})}}}, async (server) => {
		const {webSearch} = await toolAgainst(server.base);

		const result = await webSearch.execute('1', {query: 'ok query', engines: ['fixture']});
		assert.equal(result.isError, undefined);
		assert.equal(result.details.ok, true);
	});
	delete process.env.PI_KEYLESS_SEARCH_CONFIG;
});

test('a date range is a different cache entry, and a bad date is an error', async () => {
	await withServer({routes: {'/items.json': {body: JSON.stringify({items: FIXTURE_ITEMS})}}}, async (server) => {
		const {webSearch} = await toolAgainst(server.base);

		await webSearch.execute('1', {query: 'linear b', engines: ['fixture']});
		const hits = server.requests.length;
		const dated = await webSearch.execute('2', {query: 'linear b', engines: ['fixture'], since: '2024-01-01'});
		// The fixture recipe declares no date filter, so the call is refused
		// rather than answered unfiltered.
		assert.equal(dated.isError, true);
		assert.equal(dated.details.ok, false);
		assert.match(dated.content[0].text, /no engine in the chain supports since 2024-01-01/);
		assert.equal(server.requests.length, hits);

		const bad = await webSearch.execute('3', {query: 'linear b', engines: ['fixture'], since: '2024-02-31'});
		assert.equal(bad.isError, true);
		assert.match(bad.content[0].text, /since must be a date/);
	});
	delete process.env.PI_KEYLESS_SEARCH_CONFIG;
});

test('a page is part of the cache key', async () => {
	await withServer({routes: {'/items.json': {body: JSON.stringify({items: FIXTURE_ITEMS})}}}, async (server) => {
		const {webSearch} = await toolAgainst(server.base);

		await webSearch.execute('1', {query: 'linear b', engines: ['fixture']});
		const hits = server.requests.length;
		const page2 = await webSearch.execute('2', {query: 'linear b', engines: ['fixture'], page: 2});
		assert.equal(page2.details.cached, undefined);
		assert.equal(server.requests.length, hits + 1);
	});
	delete process.env.PI_KEYLESS_SEARCH_CONFIG;
});
