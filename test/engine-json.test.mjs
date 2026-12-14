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
