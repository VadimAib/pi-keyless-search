import assert from 'node:assert/strict';
import {test} from 'node:test';
import {search} from '../dist/chain.js';
import {withServer} from './helpers/server.mjs';

/** A JSON engine pointed at the local fixture server. */
function engine(base, overrides = {}) {
	return {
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
		...overrides,
	};
}

test('a JSON engine answers a query end to end', async () => {
	await withServer({}, async (server) => {
		const response = await search([engine(server.base)], 'linear b', {limit: 3});

		assert.equal(response.engine, 'fixture');
		assert.deepEqual(
			response.results.map((result) => result.url),
			['https://example.com/first', 'https://example.com/second', 'https://example.com/third'],
		);
		assert.equal(response.results[0].title, 'First hit');
		assert.equal(response.results[0].snippet, 'A & B');
		assert.deepEqual(response.failures, []);
	});
});

test('the query is URL-encoded into the template', async () => {
	await withServer({}, async (server) => {
		await search([engine(server.base)], 'a b&c', {limit: 1});
		assert.equal(server.requests[0].query.get('q'), 'a b&c');
	});
});
