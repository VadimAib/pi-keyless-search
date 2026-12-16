import assert from 'node:assert/strict';
import {test} from 'node:test';
import {search} from '../dist/chain.js';
import {pacer} from '../dist/pace.js';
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

test('a blocked duckduckgo is recorded as a failure and the chain moves on', async () => {
	pacer.reset();
	await withServer(
		{
			routes: {
				'/blocked.json': {status: 202, body: ''},
				'/items.json': {body: JSON.stringify({items: [{title: 'hit', url: 'https://example.com/hit'}]})},
			},
		},
		async (server) => {
			const ddg = engine(`${server.base}/blocked.json`, {
				name: 'duckduckgo',
				url: `${server.base}/blocked.json?q={query}`,
			});
			const working = engine(server.base, {name: 'mwmbl'});

			const response = await search([ddg, working], 'linear b', {limit: 3});

			assert.equal(response.results.length, 1);
			assert.equal(response.results[0].title, 'hit');
			assert.equal(response.results[0].engine, 'mwmbl');
			assert.equal(response.failures.length, 1);
			assert.equal(response.failures[0].engine, 'duckduckgo');
			assert.match(response.failures[0].reason, /^blocked: HTTP 202/);
		},
	);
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
			// An empty answer is not a failure: zeta answered, with nothing.
			assert.deepEqual(response.failures, []);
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

test('a category search queries every engine and merges round-robin', async () => {
	const json = (items) => ({body: JSON.stringify({items}), headers: {'content-type': 'application/json'}});
	await withServer(
		{routes: {'/a.json': json([{title: 'a1', url: 'https://example.com/a1'}, {title: 'a2', url: 'https://example.com/a2'}]), '/b.json': json([{title: 'b1', url: 'https://example.com/b1'}])}},
		async (server) => {
			const a = engine(server.base, {name: 'a', url: `${server.base}/a.json?q={query}`});
			const b = engine(server.base, {name: 'b', url: `${server.base}/b.json?q={query}`});

			const response = await search([a, b], 'linear b', {limit: 10, category: 'web'});

			assert.deepEqual(response.engines, ['a', 'b']);
			assert.deepEqual(
				response.results.map((result) => [result.title, result.engine]),
				[
					['a1', 'a'],
					['b1', 'b'],
					['a2', 'a'],
				],
			);
		},
	);
});

test('a duplicate URL is kept once, at its first position', async () => {
	const json = (items) => ({body: JSON.stringify({items}), headers: {'content-type': 'application/json'}});
	await withServer(
		{routes: {
			'/a.json': json([{title: 'x1', url: 'https://Example.com/x1'}, {title: 'x2a', url: 'https://example.com/x2/'}]),
			'/b.json': json([{title: 'x2b', url: 'https://example.com/x2'}, {title: 'x3', url: 'https://example.com/x3#top'}]),
		}},
		async (server) => {
			const a = engine(server.base, {name: 'a', url: `${server.base}/a.json?q={query}`});
			const b = engine(server.base, {name: 'b', url: `${server.base}/b.json?q={query}`});

			const response = await search([a, b], 'linear b', {limit: 10, category: 'web'});

			assert.deepEqual(
				response.results.map((result) => [result.title, result.engine]),
				[
					['x1', 'a'],
					['x2b', 'b'],
					['x3', 'b'],
				],
			);
			assert.deepEqual(response.failures, []);
		},
	);
});

test('fan-out never runs more than three engines at once', async () => {
	let inFlight = 0;
	let maxInFlight = 0;
	const slow = () => {
		inFlight++;
		maxInFlight = Math.max(maxInFlight, inFlight);
		return new Promise((resolve) =>
			setTimeout(() => {
				inFlight--;
				resolve({body: JSON.stringify({items: []}), headers: {'content-type': 'application/json'}});
			}, 300),
		);
	};

	const routes = {};
	for (let index = 1; index <= 5; index++) routes[`/s${index}.json`] = slow;

	await withServer({routes}, async (server) => {
		const slowEngines = Array.from({length: 5}, (_, index) =>
			engine(server.base, {name: `s${index + 1}`, url: `${server.base}/s${index + 1}.json?q={query}`}),
		);

		const response = await search(slowEngines, 'linear b', {limit: 3, category: 'web'});
		assert.deepEqual(response.results, []);
		assert.ok(maxInFlight >= 3, `expected at least 3 in flight, saw ${maxInFlight}`);
		assert.ok(maxInFlight <= 3, `expected at most 3 in flight, saw ${maxInFlight}`);
	});
});

test('an explicit engine list with mode all merges in caller order', async () => {
	const json = (items) => ({body: JSON.stringify({items}), headers: {'content-type': 'application/json'}});
	await withServer(
		{routes: {
			'/a.json': json([{title: 'a1', url: 'https://example.com/a1'}]),
			'/b.json': json([{title: 'b1', url: 'https://example.com/b1'}]),
		}},
		async (server) => {
			const a = engine(server.base, {name: 'a', url: `${server.base}/a.json?q={query}`});
			const b = engine(server.base, {name: 'b', url: `${server.base}/b.json?q={query}`});

			const response = await search([b, a], 'linear b', {limit: 10, engines: ['b', 'a'], mode: 'all'});

			assert.deepEqual(
				response.results.map((result) => [result.title, result.engine]),
				[
					['b1', 'b'],
					['a1', 'a'],
				],
			);
		},
	);
});

test('skipped items are counted when a required field is missing', async () => {
	const json = (items) => ({body: JSON.stringify({items}), headers: {'content-type': 'application/json'}});
	await withServer(
		{routes: {'/items.json': json([
			{title: 'has url', url: 'https://example.com/has-url'},
			{title: 'no url'},
			{title: 'no title'},
		])}},
		async (server) => {
			const e = engine(server.base, {
				name: 'fixture',
				url: `${server.base}/items.json?q={query}`,
				fields: {
					title: {path: 'title', required: true},
					url: {path: 'url', required: true},
				},
			});

			const response = await search([e], 'linear b', {limit: 10, category: 'web'});

			assert.equal(response.results.length, 1);
			assert.equal(response.results[0].title, 'has url');
			assert.equal(response.skipped, 2);
			assert.deepEqual(response.failures, []);
		},
	);
});

test('an empty answer is no results, not a failure', async () => {
	await withServer(
		{routes: {'/empty.json': {body: JSON.stringify({items: []})}}},
		async (server) => {
			const empty = engine(server.base, {
				name: 'empty',
				url: `${server.base}/empty.json?q={query}`,
			});

			for (const mode of ['all', 'first']) {
				const response = await search([empty], 'linear b', {limit: 3, mode});
				assert.deepEqual(response.results, []);
				assert.deepEqual(response.engines, []);
				assert.deepEqual(response.failures, []);
			}
		},
	);
});

test('every engine errored: each failure is named in the error', async () => {
	await withServer(
		{
			routes: {
				'/empty.json': {body: JSON.stringify({items: []})},
			},
		},
		server => {
			const broken = engine(server.base, {
				name: 'broken',
				url: `${server.base}/missing.json?q={query}`,
			});
			const gone = engine(server.base, {
				name: 'gone',
				url: `${server.base}/also-missing.json?q={query}`,
			});

			return assert.rejects(
				() => search([broken, gone], 'linear b', {limit: 3}),
				(error) =>
					/failed/.test(error.message) &&
					/\bbroken \(/.test(error.message) &&
					/\bgone \(/.test(error.message),
			);
		},
	);
});

test('minIntervalMs spaces repeated calls to the same engine', async () => {
	pacer.reset();
	await withServer({}, async (server) => {
		const paced = engine(server.base, {minIntervalMs: 60});
		const started = Date.now();
		await search([paced], 'first', {limit: 1});
		await search([paced], 'second', {limit: 1});
		assert.ok(Date.now() - started >= 55, `waited ${Date.now() - started} ms`);
		assert.equal(server.requests.length, 2);
	});
});

test('a 429 with Retry-After parks the engine for the next call', async () => {
	pacer.reset();
	await withServer(
		{routes: {'/items.json': {status: 429, headers: {'retry-after': '60'}}}},
		async (server) => {
			const limited = engine(server.base);
			await assert.rejects(() => search([limited], 'first', {limit: 1}), /blocked: HTTP 429/);
			const hits = server.requests.length;
			await assert.rejects(() => search([limited], 'second', {limit: 1}), /rate limited/);
			assert.equal(server.requests.length, hits); // no second request spent
		},
	);
});

test('a config pacing override beats the recipe minIntervalMs', async () => {
	pacer.reset();
	await withServer({}, async (server) => {
		// The recipe says 0 ms; the override says 60 ms.
		const paced = engine(server.base);
		const started = Date.now();
		await search([paced], 'first', {limit: 1, pacing: {fixture: 60}});
		await search([paced], 'second', {limit: 1, pacing: {fixture: 60}});
		assert.ok(Date.now() - started >= 55, `waited ${Date.now() - started} ms`);
		assert.equal(server.requests.length, 2);
	});
});

test('a timeout retries once with a shorter query', async () => {
	pacer.reset();
	await withServer(
		{
			routes: {
				'/items.json': (url) => {
					if (url.searchParams.get('q') === 'linear b') return new Promise(() => {});
					return {
						body: JSON.stringify({items: [{title: 'short', url: 'https://example.com/short'}]}),
						headers: {'content-type': 'application/json'},
					};
				},
			},
		},
		async (server) => {
			const slow = engine(server.base, {timeoutMs: 50, onTimeout: {words: 2, timeoutMs: 500}});

			const response = await search([slow], 'linear b', {limit: 3});

			assert.deepEqual(response.results.map((result) => result.title), ['short']);
			assert.deepEqual(
				server.requests.map((request) => request.query.get('q')),
				['linear b', 'linear'],
			);
		},
	);
});

test('a fallback that also times out is one failure, not a loop', async () => {
	pacer.reset();
	await withServer(
		{routes: {'/items.json': () => new Promise(() => {})}},
		async (server) => {
			const slow = engine(server.base, {timeoutMs: 50, onTimeout: {words: 2, timeoutMs: 50}});

			await assert.rejects(() => search([slow], 'linear b', {limit: 3}), /timeout/);
			assert.equal(server.requests.length, 2);
		},
	);
});

test('a one-word query has no shorter fallback', async () => {
	pacer.reset();
	await withServer(
		{routes: {'/items.json': () => new Promise(() => {})}},
		async (server) => {
			const slow = engine(server.base, {timeoutMs: 50, onTimeout: {words: 2, timeoutMs: 500}});

			await assert.rejects(() => search([slow], 'linear', {limit: 3}), /timeout/);
			assert.equal(server.requests.length, 1);
		},
	);
});

test('failures are reported in chain order, not completion order', async () => {
	await withServer(
		{
			routes: {
				'/slow.json': () =>
					new Promise((resolve) =>
						setTimeout(() => resolve({status: 500, body: 'x'}), 100),
					),
				'/fast.json': {status: 404},
			},
		},
		async (server) => {
			const slow = engine(server.base, {name: 'slow', url: `${server.base}/slow.json?q={query}`});
			const fast = engine(server.base, {name: 'fast', url: `${server.base}/fast.json?q={query}`});

			await assert.rejects(
				() => search([slow, fast], 'linear b', {engines: ['slow', 'fast'], mode: 'all', limit: 3}),
				(error) => error.message.indexOf('slow (') < error.message.indexOf('fast ('),
			);
		},
	);
});

test('a limit below one is clamped to one', async () => {
	await withServer({}, async (server) => {
		const response = await search([engine(server.base)], 'linear b', {limit: 0});
		assert.equal(response.results.length, 1);
	});
});

test('an unknown engine name is reported, not silently dropped', async () => {
	await withServer({}, async (server) => {
		const response = await search([engine(server.base)], 'linear b', {
			engines: ['fixture', 'nope'],
			limit: 3,
		});
		assert.deepEqual(response.engines, ['fixture']);
		assert.deepEqual(response.failures, [{engine: 'nope', reason: 'no such engine'}]);
	});
});

test('urls that differ only in path case are not deduplicated', async () => {
	const json = (items) => ({body: JSON.stringify({items}), headers: {'content-type': 'application/json'}});
	await withServer(
		{routes: {
			'/a.json': json([{title: 'upper', url: 'https://example.com/Case'}]),
			'/b.json': json([{title: 'lower', url: 'https://example.com/case'}]),
		}},
		async (server) => {
			const a = engine(server.base, {name: 'a', url: `${server.base}/a.json?q={query}`});
			const b = engine(server.base, {name: 'b', url: `${server.base}/b.json?q={query}`});

			const response = await search([a, b], 'linear b', {limit: 10, category: 'web'});

			assert.deepEqual(response.results.map((result) => result.title), ['upper', 'lower']);
		},
	);
});

test('a filter no engine in the chain supports is an error, not unfiltered hits', async () => {
	await withServer({}, async (server) => {
		const plain = engine(server.base, {name: 'plain'});
		await assert.rejects(
			() => search([plain], 'linear b', {limit: 3, filters: {since: '2024-01-01'}}),
			(error) =>
				/^no engine in the chain supports since 2024-01-01 \(plain\)/.test(error.message) &&
				/drop the filter/.test(error.message),
		);
		// No request went out: the call was refused before the fan-out.
		assert.equal(server.requests.length, 0);
	});
});

test('a filter one engine supports runs, and the others are named in filtersIgnored', async () => {
	await withServer({}, async (server) => {
		const dated = engine(server.base, {
			name: 'dated',
			dateFilter: {since: {param: 'from', value: '{value}'}},
		});
		const plain = engine(server.base, {name: 'plain'});

		const response = await search([dated, plain], 'linear b', {
			limit: 3,
			category: 'web',
			filters: {since: '2024-01-01'},
		});

		assert.deepEqual(response.engines, ['dated', 'plain']);
		assert.deepEqual(response.filtersIgnored, ['plain']);
		const datedRequest = server.requests.find((request) => request.query.get('from'));
		assert.equal(datedRequest.query.get('from'), '2024-01-01');
		const plainRequest = server.requests.find((request) => !request.query.get('from'));
		assert.equal(plainRequest.query.get('from'), null);
	});
});

test('a page reaches the engine and is not reported as an ignored filter', async () => {
	await withServer({}, async (server) => {
		const paged = engine(server.base, {
			name: 'paged',
			url: `${server.base}/items.json?q={query}&page={page}`,
			paging: {},
		});
		const response = await search([paged], 'linear b', {limit: 3, filters: {page: 2}});
		assert.equal(server.requests[0].query.get('page'), '2');
		assert.deepEqual(response.filtersIgnored, []);
	});
});

test('filtersIgnored lists only engines that answered', async () => {
	await withServer({}, async (server) => {
		const broken = engine(server.base, {
			name: 'broken',
			url: `${server.base}/missing.json?q={query}`,
		});
		const dated = engine(server.base, {
			name: 'dated',
			dateFilter: {since: {param: 'from', value: '{value}'}},
		});
		const response = await search([broken, dated], 'linear b', {
			limit: 3,
			category: 'web',
			filters: {since: '2024-01-01'},
		});
		assert.deepEqual(response.engines, ['dated']);
		assert.deepEqual(response.filtersIgnored, []);
		assert.deepEqual(response.failures.map((failure) => failure.engine), ['broken']);
	});
});
