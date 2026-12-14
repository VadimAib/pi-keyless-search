import assert from 'node:assert/strict';
import {test} from 'node:test';
import {SearchCache} from '../dist/cache.js';

const response = {results: [], engines: [], failures: []};

test('a stored response is returned on the same key', () => {
	const cache = new SearchCache();
	const key = SearchCache.key('linear b', undefined, undefined, 10, undefined);
	assert.equal(cache.get(key), undefined);
	cache.set(key, response);
	assert.equal(cache.get(key), response);
});

test('different inputs build different keys', () => {
	const base = SearchCache.key('q', undefined, undefined, 10, undefined);
	assert.notEqual(SearchCache.key('other', undefined, undefined, 10, undefined), base);
	assert.notEqual(SearchCache.key('q', 'web', undefined, 10, undefined), base);
	assert.notEqual(SearchCache.key('q', undefined, ['a', 'b'], 10, undefined), base);
	assert.notEqual(SearchCache.key('q', undefined, undefined, 5, undefined), base);
	assert.notEqual(SearchCache.key('q', undefined, undefined, 10, 'first'), base);
	// order inside an explicit engine list matters
	assert.notEqual(
		SearchCache.key('q', undefined, ['a', 'b'], 10, undefined),
		SearchCache.key('q', undefined, ['b', 'a'], 10, undefined),
	);
});

test('an entry expires after the TTL', () => {
	const cache = new SearchCache({ttlMs: 10});
	const key = SearchCache.key('q', undefined, undefined, 10, undefined);
	cache.set(key, response);
	assert.equal(cache.get(key), response);
	return new Promise((resolve) => setTimeout(resolve, 25)).then(() => {
		assert.equal(cache.get(key), undefined);
	});
});

test('the oldest entry is evicted at the cap', () => {
	const cache = new SearchCache({max: 3});
	const k1 = SearchCache.key('one', undefined, undefined, 10, undefined);
	const k2 = SearchCache.key('two', undefined, undefined, 10, undefined);
	const k3 = SearchCache.key('three', undefined, undefined, 10, undefined);
	const k4 = SearchCache.key('four', undefined, undefined, 10, undefined);
	cache.set(k1, response);
	cache.set(k2, response);
	// refresh k1 so it is no longer the oldest
	cache.set(k1, response);
	cache.set(k3, response);
	assert.equal(cache.get(k1), response);
	assert.equal(cache.get(k2), response);
	assert.equal(cache.get(k3), response);
	cache.set(k4, response);
	// k2 was the oldest and must be gone; k1 was refreshed
	assert.equal(cache.get(k2), undefined);
	assert.equal(cache.get(k1), response);
	assert.equal(cache.get(k3), response);
	assert.equal(cache.get(k4), response);
});
