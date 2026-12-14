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

		assert.deepEqual(response.engines, ['fixture']);
		assert.deepEqual(
			response.results.map((result) => result.url),
			['https://example.com/first', 'https://example.com/second', 'https://example.com/third'],
		);
		assert.equal(response.results[0].title, 'First hit');
		assert.equal(response.results[0].snippet, 'A & B');
		assert.equal(response.results[0].engine, 'fixture');
		assert.deepEqual(response.failures, []);
	});
});

test('the query is URL-encoded into the template', async () => {
	await withServer({}, async (server) => {
		await search([engine(server.base)], 'a b&c', {limit: 1});
		assert.equal(server.requests[0].query.get('q'), 'a b&c');
	});
});

test('a broken engine is recorded, the next one answers', async () => {
	await withServer({}, async (server) => {
		const broken = engine(server.base, {
			name: 'broken',
			url: `${server.base}/missing.json?q={query}`,
		});
		const working = engine(server.base);

		const response = await search([broken, working], 'linear b', {limit: 3});

		assert.deepEqual(response.engines, ['fixture']);
		assert.equal(response.failures.length, 1);
		assert.equal(response.failures[0].engine, 'broken');
		assert.match(response.failures[0].reason, /recipe: HTTP 404/);
		assert.equal(response.results.length, 3);
		assert.equal(response.results[0].engine, 'fixture');
	});
});

test('category engines run by order, not by name', async () => {
	await withServer(
		{routes: {'/empty.json': {body: JSON.stringify({items: []})}}},
		async (server) => {
			const late = engine(server.base, {name: 'alpha', order: 200, category: 'code'});
			const early = engine(server.base, {
				name: 'zeta',
				order: 10,
				category: 'code',
				url: `${server.base}/empty.json?q={query}`,
			});

			const response = await search([late, early], 'linear b', {limit: 3, category: 'code'});

			assert.deepEqual(response.engines, ['alpha']);
			assert.equal(response.failures.length, 1);
			assert.equal(response.failures[0].engine, 'zeta');
			assert.equal(response.failures[0].reason, 'no results');
		},
	);
});

test('an explicit engine list keeps the caller order', async () => {
	await withServer(
		{routes: {'/empty.json': {body: JSON.stringify({items: []})}}},
		async (server) => {
			const late = engine(server.base, {name: 'alpha', order: 200, category: 'code'});
			const early = engine(server.base, {
				name: 'zeta',
				order: 10,
				category: 'code',
				url: `${server.base}/empty.json?q={query}`,
			});

			const response = await search(
				[late, early],
				'linear b',
				{limit: 3, category: 'code', engines: ['alpha', 'zeta']},
			);

			assert.deepEqual(response.engines, ['alpha']);
			assert.equal(response.failures.length, 0);
		},
	);
});

test('every engine failed: each failure is named in the error', async () => {
	await withServer(
		{
			routes: {
				'/empty.json': {body: JSON.stringify({items: []})},
			},
		},
		async (server) => {
			const broken = engine(server.base, {
				name: 'broken',
				url: `${server.base}/missing.json?q={query}`,
			});
			const empty = engine(server.base, {
				name: 'empty',
				url: `${server.base}/empty.json?q={query}`,
			});

			await assert.rejects(
				() => search([broken, empty], 'linear b', {limit: 3}),
				(error) =>
					/failed/.test(error.message) &&
					/\bbroken \(/.test(error.message) &&
					/\bempty \(no results\)/.test(error.message),
			);
		},
	);
});
