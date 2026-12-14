import assert from 'node:assert/strict';
import {test} from 'node:test';
import {runHtmlEngine} from '../dist/engine-html.js';
import {HttpError} from '../dist/http.js';
import {withServer} from './helpers/server.mjs';

function htmlEngine(base, file, overrides = {}) {
	return {
		name: 'html',
		category: 'web',
		kind: 'html',
		url: `${base}/${file}?q={query}`,
		item: '.result',
		ready: '#results',
		fields: {
			title: {selector: '.link'},
			url: {selector: '.link', attr: 'href'},
			snippet: {selector: '.snippet'},
		},
		...overrides,
	};
}

test('an HTML engine maps items and resolves relative URLs', async () => {
	await withServer({}, async (server) => {
		const {results} = await runHtmlEngine(htmlEngine(server.base, 'html-results.html'), 'linear b', {
			limit: 10,
		});

		assert.deepEqual(
			results.map((result) => [result.title, result.url]),
			[
				['Title A', `${server.base}/a`],
				['Title B', 'https://other.example/b'],
			],
		);
		assert.equal(results[0].snippet, 'Snippet for A');
	});
});

test('an empty result page is an empty answer, not an error', async () => {
	await withServer({}, async (server) => {
		const {results} = await runHtmlEngine(
			htmlEngine(server.base, 'html-empty.html', {empty: '.nothing'}),
			'linear b',
			{limit: 10},
		);
		assert.deepEqual(results, []);
	});
});

test('a block page is a blocked failure', async () => {
	await withServer({}, async (server) => {
		await assert.rejects(
			runHtmlEngine(
				htmlEngine(server.base, 'html-blocked.html', {blocked: ['.captcha']}),
				'linear b',
				{limit: 10},
			),
			(error) => error instanceof HttpError && error.kind === 'blocked',
		);
	});
});

test('a page where ready never matched is a recipe failure', async () => {
	await withServer({}, async (server) => {
		await assert.rejects(
			runHtmlEngine(htmlEngine(server.base, 'html-notready.html'), 'linear b', {limit: 10}),
			(error) => error instanceof HttpError && error.kind === 'recipe',
		);
	});
});

test('an HTML engine item without a url is skipped and counted', async () => {
	const html = `
		<html><body id="results">
			<div class="result"><a class="link" href="/a">Item A</a></div>
			<div class="result"><span class="title">Item B no link</span></div>
		</body></html>
	`;
	await withServer({routes: {'/page.html': {body: html}}}, async (server) => {
		const {results, skipped} = await runHtmlEngine(
			{
				name: 'html',
				category: 'web',
				kind: 'html',
				url: `${server.base}/page.html?q={query}`,
				ready: '#results',
				item: '.result',
				fields: {
					title: {selector: '.link, .title'},
					url: {selector: '.link', attr: 'href'},
				},
			},
			'linear b',
			{limit: 10},
		);
		assert.equal(results.length, 1);
		assert.equal(results[0].title, 'Item A');
		assert.equal(skipped, 1);
	});
});
