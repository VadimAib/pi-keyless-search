import assert from 'node:assert/strict';
import {test} from 'node:test';
import {runJsonEngine} from '../dist/engine-json.js';
import {withServer} from './helpers/server.mjs';

function jsonEngine(base, overrides = {}) {
	return {
		name: 'json',
		category: 'web',
		kind: 'json',
		url: `${base}/items.json?q={query}`,
		results: 'items',
		fields: {
			title: {path: 'title'},
			url: {path: 'url'},
			snippet: {path: 'snippet'},
		},
		...overrides,
	};
}

test('a POST engine sends the body and records the request', async () => {
	await withServer({routes: {'/post.json': {body: JSON.stringify({items: []})}}}, async (server) => {
		const engine = jsonEngine(server.base, {
			name: 'post',
			url: `${server.base}/post.json`,
			method: 'POST',
			body: '{"q":"{query}"}',
			headers: {'content-type': 'application/json'},
		});

		await runJsonEngine(engine, 'linear b', {limit: 3});

		const request = server.requests.find((record) => record.method === 'POST');
		assert.ok(request, 'no POST request was recorded');
		assert.equal(request.body, '{"q":"linear%20b"}'); // {query} is URL-encoded, as in the url template
		assert.equal(request.headers['content-type'], 'application/json');
	});
});

test('an item without a url is skipped and counted', async () => {
	const items = [{title: 'no url'}, {title: 'kept', url: 'https://example.com/kept'}];
	await withServer({routes: {'/items.json': {body: JSON.stringify({items})}}}, async (server) => {
		const {results, skipped} = await runJsonEngine(jsonEngine(server.base), 'linear b', {limit: 3});
		assert.deepEqual(results.map((result) => result.title), ['kept']);
		assert.equal(skipped, 1);
	});
});

test('a url prefix is prepended to relative urls', async () => {
	const items = [{title: 'page', url: '/docs/page'}];
	await withServer(
		{routes: {'/items.json': {body: JSON.stringify({items})}}},
		async (server) => {
			const {results} = await runJsonEngine(
				jsonEngine(server.base, {urlPrefix: 'https://docs.example.com'}),
				'linear b',
				{limit: 3},
			);
			assert.equal(results[0].url, 'https://docs.example.com/docs/page');
		},
	);
});

test('a urlTemplate renders from item fields and skips missing placeholders', async () => {
	const items = [
		{title: 'with doi', doi: '10.1234/x'},
		{title: 'without doi'},
	];
	await withServer(
		{routes: {'/items.json': {body: JSON.stringify({items})}}},
		async (server) => {
			const {results, skipped} = await runJsonEngine(
				jsonEngine(server.base, {
					urlTemplate: 'https://doi.org/{doi}',
					fields: {title: {path: 'title'}, url: {path: 'doi', required: true}},
				}),
				'linear b',
				{limit: 3},
			);
			assert.deepEqual(results.map((result) => [result.title, result.url]), [
				['with doi', 'https://doi.org/10.1234/x'],
			]);
			assert.equal(skipped, 1);
		},
	);
});

test('a results path walks into nested objects', async () => {
	const payload = {message: {items: [{title: 'nested', url: 'https://example.com/nested'}]}};
	await withServer(
		{routes: {'/items.json': {body: JSON.stringify(payload)}}},
		async (server) => {
			const {results} = await runJsonEngine(
				jsonEngine(server.base, {results: 'message/items'}),
				'linear b',
				{limit: 3},
			);
			assert.equal(results[0].title, 'nested');
		},
	);
});

test('queryStyle tags turns the query into repeated tag parameters', async () => {

test('queryStyle tags: one word is one tag', async () => {
	await withServer({}, async (server) => {
		const engine = jsonEngine(server.base, {
			url: `${server.base}/items.json?{tags}`,
			queryStyle: 'tags',
		});

		await runJsonEngine(engine, 'linear', {limit: 3});

		assert.deepEqual(server.requests[0].query.getAll('tag'), ['linear']);
	});
});

test('queryStyle tags: two and three words are all kept', async () => {
	await withServer({}, async (server) => {
		const engine = jsonEngine(server.base, {
			url: `${server.base}/items.json?{tags}`,
			queryStyle: 'tags',
		});

		await runJsonEngine(engine, 'rust async', {limit: 3});
		assert.deepEqual(server.requests[0].query.getAll('tag'), ['rust', 'async']);

		await runJsonEngine(engine, 'rust async runtime', {limit: 3});
		assert.deepEqual(server.requests[1].query.getAll('tag'), ['rust', 'async', 'runtime']);
	});
});

test('queryStyle tags: four or more words keep the three longest meaningful', async () => {
	await withServer({}, async (server) => {
		const engine = jsonEngine(server.base, {
			url: `${server.base}/items.json?{tags}`,
			queryStyle: 'tags',
		});

		await runJsonEngine(engine, 'the linear regression model comparison', {limit: 3});

		assert.deepEqual(server.requests[0].query.getAll('tag'), [
			'linear',
			'regression',
			'comparison',
		]);
	});
});
	await withServer({}, async (server) => {
		const engine = jsonEngine(server.base, {
			url: `${server.base}/items.json?{tags}`,
			queryStyle: 'tags',
		});

		await runJsonEngine(engine, 'linear b', {limit: 3});

		assert.deepEqual(server.requests[0].query.getAll('tag'), ['linear', 'b']);
	});
});

test('a sort date call switches to the recipe sort.dateUrl endpoint', async () => {
	const hits = {hits: [{title: 'new', url: 'https://example.com/new'}]};
	const dated = {hits: [{title: 'dated', url: 'https://example.com/dated'}]};
	await withServer(
		{routes: {'/items.json': {body: JSON.stringify(hits)}, '/dated.json': {body: JSON.stringify(dated)}}},
		async (server) => {
			const engine = jsonEngine(server.base, {
				results: 'hits',
				sort: {dateUrl: `${server.base}/dated.json?q={query}`},
			});

			const sorted = await runJsonEngine(engine, 'linear', {limit: 3, filters: {sort: 'date'}});
			assert.deepEqual(sorted.results.map((result) => result.title), ['dated']);
			assert.equal(server.requests[0].path, '/dated.json');

			// A relevance call stays on the plain url.
			await runJsonEngine(engine, 'linear', {limit: 3});
			assert.equal(server.requests[1].path, '/items.json');
		},
	);
});

test('a timeout override replaces the recipe timeoutMs', async () => {
	await withServer(
		{routes: {'/items.json': () => new Promise(() => {})}},
		async (server) => {
			const engine = jsonEngine(server.base, {timeoutMs: 60_000});
			const started = Date.now();

			await assert.rejects(
				() => runJsonEngine(engine, 'linear b', {limit: 3, timeoutMs: 50}),
				/timed out after 50 ms/,
			);
			assert.ok(Date.now() - started < 5_000, `waited ${Date.now() - started} ms`);
		},
	);
});
