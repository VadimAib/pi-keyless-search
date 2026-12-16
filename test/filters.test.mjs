import assert from 'node:assert/strict';
import {test} from 'node:test';
import {runJsonEngine} from '../dist/engine-json.js';
import {
	filterValues,
	filteredQuery,
	hasFilters,
	normalizeDate,
	pageValue,
	readFilters,
	unixSeconds,
	unsupported,
	urlFragments,
} from '../dist/filters.js';
import {fillTemplate} from '../dist/http.js';
import {withServer} from './helpers/server.mjs';

const ITEMS = [{title: 'one', url: 'https://example.com/1'}];

function engine(base, overrides = {}) {
	return {
		name: 'fixture',
		category: 'web',
		kind: 'json',
		url: `${base}/items.json?q={query}`,
		results: 'items',
		fields: {title: {path: 'title'}, url: {path: 'url'}},
		...overrides,
	};
}

test('a date is normalised to YYYY-MM-DD and a non-day is refused', () => {
	assert.equal(normalizeDate('2024-03-05'), '2024-03-05');
	assert.equal(normalizeDate('2024-03-05T10:00:00Z'), '2024-03-05');
	assert.equal(normalizeDate('2024-02-31'), undefined); // rolls over to March
	assert.equal(normalizeDate('2024-13-01'), undefined);
	assert.equal(normalizeDate('yesterday'), undefined);
	assert.equal(normalizeDate(20240305), undefined);
	assert.equal(unixSeconds('2024-01-01'), 1704067200);
});

test('readFilters refuses a bad date, a reversed range, a bad page and a bad sort', () => {
	assert.deepEqual(readFilters({since: '2024-01-01', until: '2024-12-31', page: 2, sort: 'date'}), {
		since: '2024-01-01',
		until: '2024-12-31',
		page: 2,
		sort: 'date',
	});
	assert.throws(() => readFilters({since: '2024-02-31'}), /since must be a date/);
	assert.throws(() => readFilters({until: 'soon'}), /until must be a date/);
	assert.throws(() => readFilters({since: '2024-12-31', until: '2024-01-01'}), /is after until/);
	assert.throws(() => readFilters({page: 0}), /page must be a whole number/);
	assert.throws(() => readFilters({page: 1.5}), /page must be a whole number/);
	assert.throws(() => readFilters({sort: 'newest'}), /sort must be/);
	assert.equal(hasFilters({}), false);
	assert.equal(hasFilters({page: 3}), false); // a page is not a filter an engine can ignore
	assert.equal(hasFilters({since: '2024-01-01'}), true);
});

test('a URL date filter is appended once and filled from the date', () => {
	const crossref = engine('http://x', {
		dateFilter: {since: {param: 'filter', value: 'from-pub-date:{value}'}},
	});
	assert.deepEqual(urlFragments(crossref, {since: '2024-01-01'}), ['filter=from-pub-date:2024-01-01']);
	// A fragment already in the URL is not repeated.
	const withDefault = engine('http://x', {
		sort: {date: 'sort=published&order=desc'},
		url: 'http://x/items.json?q={query}&sort=published&order=desc',
	});
	assert.deepEqual(urlFragments(withDefault, {sort: 'date'}), []);
});

test('date values that share a parameter are comma-joined, not repeated', () => {
	// Crossref answers 400 to two `filter=` parameters (measured 2026-12-16).
	const crossref = engine('http://x', {
		dateFilter: {
			since: {param: 'filter', value: 'from-pub-date:{value}'},
			until: {param: 'filter', value: 'until-pub-date:{value}'},
		},
	});
	assert.deepEqual(urlFragments(crossref, {since: '2024-01-01', until: '2024-12-31'}), [
		'filter=from-pub-date:2024-01-01,until-pub-date:2024-12-31',
	]);
	// Different parameters stay separate.
	const stackexchange = engine('http://x', {
		dateFilter: {
			since: {param: 'fromdate', value: '{unix}'},
			until: {param: 'todate', value: '{unix}'},
		},
	});
	assert.deepEqual(urlFragments(stackexchange, {since: '2024-01-01', until: '2024-12-31'}), [
		'fromdate=1704067200',
		'todate=1735603200',
	]);
});

test('a unix timestamp filter is filled from the day', () => {
	const hn = engine('http://x', {
		dateFilter: {since: {param: 'numericFilters', value: 'created_at_i>{unix}'}},
	});
	assert.deepEqual(urlFragments(hn, {since: '2024-01-01'}), ['numericFilters=created_at_i>1704067200']);
});

test('a query-side date filter is appended to the search text', () => {
	const github = engine('http://x', {
		dateFilter: {since: {query: ' pushed:>{value}'}, until: {query: ' pushed:<{value}'}},
	});
	assert.equal(filteredQuery(github, 'linear', {since: '2024-01-01'}), 'linear pushed:>2024-01-01');
	assert.equal(
		filteredQuery(github, 'linear', {since: '2024-01-01', until: '2024-12-31'}),
		'linear pushed:>2024-01-01 pushed:<2024-12-31',
	);
	assert.equal(filteredQuery(github, 'linear', {}), 'linear');
});

test('the page number follows the recipe: 1-based, 0-based, or an item offset', () => {
	const oneBased = engine('http://x', {paging: {}});
	assert.equal(pageValue(oneBased, {page: 1}, 10), 1);
	assert.equal(pageValue(oneBased, {page: 3}, 10), 3);
	const zeroBased = engine('http://x', {paging: {pageStart: 0}});
	assert.equal(pageValue(zeroBased, {page: 1}, 10), 0);
	assert.equal(pageValue(zeroBased, {page: 2}, 10), 1);
	const offset = engine('http://x', {paging: {pageOffset: true}});
	assert.equal(pageValue(offset, {page: 1}, 10), 0);
	assert.equal(pageValue(offset, {page: 3}, 10), 20);
	assert.deepEqual(filterValues(offset, {page: 2}, 5), {limit: 5, page: 5});
});

test('an engine that declares nothing is reported, not silently unfiltered', () => {
	const plain = engine('http://x');
	assert.deepEqual(unsupported(plain, {since: '2024-01-01', sort: 'date'}), ['since', 'sort']);
	const dated = engine('http://x', {dateFilter: {since: {param: 'from', value: '{value}'}}});
	assert.deepEqual(unsupported(dated, {since: '2024-01-01'}), []);
	assert.deepEqual(unsupported(dated, {until: '2024-01-01'}), ['until']);
	assert.deepEqual(unsupported(dated, {page: 4}), []); // a page is never "unsupported"
	// A date-sort endpoint is a sort declaration too: it is honoured, not ignored.
	const dateEndpoint = engine('http://x', {sort: {dateUrl: 'http://x/dated.json?q={query}'}});
	assert.deepEqual(unsupported(dateEndpoint, {sort: 'date'}), []);
});

test('fillTemplate fills {limit} and {page} and leaves an unfilled placeholder alone', () => {
	assert.equal(fillTemplate('a?n={limit}&p={page}', {query: 'q', limit: 20, page: 2}), 'a?n=20&p=2');
	assert.equal(fillTemplate('a?n={limit}', {query: 'q'}), 'a?n={limit}');
	assert.equal(fillTemplate('a?q={query}', {query: 'linear b'}), 'a?q=linear%20b');
});

test('the page size reaches the engine: {limit} in the url', async () => {
	await withServer({routes: {'/items.json': {body: JSON.stringify({items: ITEMS})}}}, async (server) => {
		const sized = engine(server.base, {url: `${server.base}/items.json?q={query}&n={limit}`});
		await runJsonEngine(sized, 'linear', {limit: 20});
		assert.equal(server.requests[0].query.get('n'), '20');
	});
});

test('a recipe limit caps the page size, and a smaller call limit wins', async () => {
	await withServer({routes: {'/items.json': {body: JSON.stringify({items: ITEMS})}}}, async (server) => {
		const capped = engine(server.base, {url: `${server.base}/items.json?q={query}&n={limit}`, limit: 100});
		await runJsonEngine(capped, 'linear', {limit: 250});
		assert.equal(server.requests[0].query.get('n'), '100');
		await runJsonEngine(capped, 'linear', {limit: 5});
		assert.equal(server.requests[1].query.get('n'), '5');
	});
});

test('a date filter and a page reach the request url', async () => {
	await withServer({routes: {'/items.json': {body: JSON.stringify({items: ITEMS})}}}, async (server) => {
		const dated = engine(server.base, {
			url: `${server.base}/items.json?q={query}&page={page}`,
			dateFilter: {since: {param: 'from', value: '{value}'}},
			paging: {},
		});
		await runJsonEngine(dated, 'linear', {limit: 10, filters: {since: '2024-01-01', page: 2}});
		const request = server.requests[0];
		assert.equal(request.query.get('from'), '2024-01-01');
		assert.equal(request.query.get('page'), '2');
	});
});

test('a POST body carries the page offset', async () => {
	await withServer({routes: {'/post.json': {body: JSON.stringify({items: ITEMS})}}}, async (server) => {
		const posted = engine(server.base, {
			url: `${server.base}/post.json`,
			method: 'POST',
			body: '{"q":"{query}","size":{limit},"from":{page}}',
			headers: {'content-type': 'application/json'},
			paging: {pageOffset: true},
		});
		await runJsonEngine(posted, 'linear', {limit: 10, filters: {page: 3}});
		assert.equal(server.requests[0].body, '{"q":"linear","size":10,"from":20}');
	});
});
