import assert from 'node:assert/strict';
import {readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {beforeEach, test} from 'node:test';
import {QuotaStore, quotaGate, quotaPath} from '../dist/quota.js';
import {search} from '../dist/chain.js';
import {pacer} from '../dist/pace.js';
import {withServer} from './helpers/server.mjs';

// The pacer is a module singleton: a park left by one test would leak into the
// next. Reset before every test; a test that simulates a restart resets again
// mid-body on purpose.
beforeEach(() => pacer.reset());

function engine(name, url, quota) {
	return {
		name,
		category: 'web',
		kind: 'json',
		url,
		results: 'items',
		fields: {
			title: {path: 'title'},
			url: {path: 'url'},
		},
		...(quota ? {quota} : {}),
	};
}

function freshStore() {
	const dir = mkdtempSync(join(tmpdir(), 'pi-keyless-search-quota-'));
	const path = join(dir, 'quota.json');
	return {dir, path, store: new QuotaStore(path)};
}

const ITEMS = JSON.stringify({items: [{title: 'T', url: 'https://example.com/t'}]});

test('a reservation persists across store instances', () => {
	const {dir, path, store} = freshStore();
	const quota = {limit: 2, window: 'month'};
	assert.deepEqual(store.reserve('e', quota), {ok: true, remaining: 1, retryAfterMs: 0});
	const again = new QuotaStore(path);
	assert.deepEqual(again.reserve('e', quota), {ok: true, remaining: 0, retryAfterMs: 0});
	const denied = again.reserve('e', quota);
	assert.equal(denied.ok, false);
	assert.equal(denied.remaining, 0);
	assert.ok(denied.retryAfterMs > 0, 'the reset is named in the refusal');
	// The file is the source of truth: an atomic write leaves no temp file.
	assert.deepEqual(readdirSync(dir), ['quota.json']);
});

test('the counter rolls over at the window end', () => {
	const {path} = freshStore();
	const start = Date.now();
	const quota = {limit: 1, window: 'day'};
	new QuotaStore(path, () => start).reserve('e', quota);
	// One day later, the window has rolled.
	new QuotaStore(path, () => start + 24 * 3_600_000 + 1000).reserve('e', quota);
	// Within the same window the counter is intact: the reserve still fails.
	assert.equal(new QuotaStore(path, () => start + 10 * 3_600_000).reserve('e', quota).ok, false);
});

test('a window change resets the counter', () => {
	const {store} = freshStore();
	store.reserve('e', {limit: 1, window: 'day'});
	// The recipe now declares a monthly window: the daily spend does not carry.
	assert.deepEqual(store.reserve('e', {limit: 1, window: 'month'}), {
		ok: true,
		remaining: 0,
		retryAfterMs: 0,
	});
});

test('exhaust parks the engine for the rest of the window', () => {
	const {path} = freshStore();
	// Use noon today so start + 1 hour stays in the same day regardless of when the test runs.
	const today = new Date();
	today.setHours(12, 0, 0, 0);
	const start = today.getTime();
	const quota = {limit: 5, window: 'day'};
	const parked = new QuotaStore(path, () => start);
	parked.reserve('e', quota);
	parked.exhaust('e', quota);
	const denied = new QuotaStore(path, () => start + 3_600_000).reserve('e', quota);
	assert.equal(denied.ok, false);
	assert.ok(denied.retryAfterMs > 0, 'still parked mid-window');
	// After the window rolls, the counter is fresh.
	assert.equal(new QuotaStore(path, () => start + 25 * 3_600_000).reserve('e', quota).ok, true);
});

test('quotaPath honours PI_KEYLESS_SEARCH_STATE, then %LOCALAPPDATA%', () => {
	assert.equal(
		quotaPath({env: {PI_KEYLESS_SEARCH_STATE: '/state/q.json'}, platform: 'linux'}),
		'/state/q.json',
	);
	assert.equal(
		quotaPath({env: {LOCALAPPDATA: 'D:\\Data'}, platform: 'win32'}),
		'D:\\Data\\pi-keyless-search\\quota.json',
	);
	// Without an override the path is platform-specific.
	assert.match(quotaPath({env: {}, platform: 'linux'}), /pi-keyless-search[\\/]quota\.json/);
});

test('a second search after the limit fails with quota exhausted and no request', async () => {
	await withServer({routes: {'/items.json': {body: ITEMS, headers: {'content-type': 'application/json'}}}}, async (server) => {
		const {store} = freshStore();
		const gate = quotaGate(store, {});
		const recipe = engine('e', `${server.base}/items.json?q={query}`, {limit: 1, window: 'day'});

		const first = await search([recipe], 'q', {engines: ['e'], quota: gate});
		assert.equal(first.results.length, 1);
		assert.equal(server.requests.length, 1);

		// The chain names the failure on the thrown error; no second request.
		await assert.rejects(
			() => search([recipe], 'q', {engines: ['e'], quota: gate}),
			(error) => /quota exhausted/.test(error.message),
		);
		assert.equal(server.requests.length, 1, 'no second request went out');
	});
});

test('a 429 exhausts the window; the next call fails fast', async () => {
	await withServer(
		{routes: {'/items.json': {status: 429, body: ITEMS, headers: {'content-type': 'application/json'}}}},
		async (server) => {
			const {store} = freshStore();
			const gate = quotaGate(store, {});
			const recipe = engine('e', `${server.base}/items.json?q={query}`, {limit: 2, window: 'day'});

			await assert.rejects(
				() => search([recipe], 'q', {engines: ['e'], quota: gate}),
				(error) => /blocked: HTTP 429/.test(error.message),
			);
			await assert.rejects(
				() => search([recipe], 'q', {engines: ['e'], quota: gate}),
				(error) => /quota exhausted/.test(error.message),
			);
			assert.equal(server.requests.length, 1, 'the 429 parked the window');
		},
	);
});

test('a config quota override wins over the recipe quota', async () => {
	await withServer(
		{routes: {'/items.json': {body: ITEMS, headers: {'content-type': 'application/json'}}}},
		async (server) => {
			const {store} = freshStore();
			// The recipe says one per day; the config override says three.
			const gate = quotaGate(store, {e: {limit: 3, window: 'day'}});
			const recipe = engine('e', `${server.base}/items.json?q={query}`, {limit: 1, window: 'day'});

			const response = await search([recipe], 'q', {engines: ['e'], quota: gate});
			assert.equal(response.failures.length, 0);
			const state = JSON.parse(readFileSync(store.path, 'utf8'));
			assert.equal(state.quotas.e.count, 1, 'the counter is taken from the override window');
			// A second call is still inside the override, but not the recipe.
			const second = await search([recipe], 'q', {engines: ['e'], quota: gate});
			assert.equal(second.failures.length, 0);
		},
	);
});

test('engines without a quota are not checked', async () => {
	await withServer(
		{routes: {'/items.json': {body: ITEMS, headers: {'content-type': 'application/json'}}}},
		async (server) => {
			const {store} = freshStore();
			const gate = quotaGate(store, {});
			const recipe = engine('e', `${server.base}/items.json?q={query}`);

			const first = await search([recipe], 'q', {engines: ['e'], quota: gate});
			const second = await search([recipe], 'q', {engines: ['e'], quota: gate});
			assert.equal(first.results.length, 1);
			assert.equal(second.results.length, 1);
			assert.equal(server.requests.length, 2, 'no quota, so both went out');
			assert.ok(!exists(store.path), 'nothing was persisted for an unquotted engine');
		},
	);
});

test('a park survives a new store instance and expires', () => {
	const {path} = freshStore();
	const start = Date.now();
	new QuotaStore(path, () => start).park('e', 60_000);

	assert.equal(new QuotaStore(path, () => start + 1_000).parkedUntil('e'), 59_000);
	assert.equal(new QuotaStore(path, () => start + 61_000).parkedUntil('e'), 0);

	// An expired park is pruned on the next write, so the file does not grow.
	new QuotaStore(path, () => start + 61_000).park('other', 1_000);
	const state = JSON.parse(readFileSync(path, 'utf8'));
	assert.equal(state.cooldowns.e, undefined);
	assert.ok(state.cooldowns.other > start + 61_000);
});

test('a version-1 flat quota file is still read', () => {
	const {path} = freshStore();
	writeFileSync(
		path,
		JSON.stringify({e: {window: 'day', count: 1, resetAt: Date.now() + 3_600_000}}),
	);

	assert.equal(new QuotaStore(path).reserve('e', {limit: 1, window: 'day'}).ok, false);
});

test('a 429 park survives a restart: the next session fails fast', async () => {
	await withServer(
		{routes: {'/items.json': {status: 429, headers: {'retry-after': '60'}}}},
		async (server) => {
			const {path} = freshStore();
			const recipe = engine('e', `${server.base}/items.json?q={query}`);

			await assert.rejects(
				() => search([recipe], 'q', {engines: ['e'], quota: quotaGate(new QuotaStore(path), {})}),
				/blocked: HTTP 429/,
			);

			// A new process: a fresh pacer and a new store over the same file.
			pacer.reset();
			await assert.rejects(
				() => search([recipe], 'q', {engines: ['e'], quota: quotaGate(new QuotaStore(path), {})}),
				/rate limited/,
			);
			assert.equal(server.requests.length, 1, 'the park was persisted, no second request went out');
		},
	);
});

test('a park survives a restart even when quotas are disabled', async () => {
	await withServer(
		{routes: {'/items.json': {status: 429, headers: {'retry-after': '60'}}}},
		async (server) => {
			const {path} = freshStore();
			const recipe = engine('e', `${server.base}/items.json?q={query}`);

			await assert.rejects(
				() => search([recipe], 'q', {engines: ['e'], quota: quotaGate(new QuotaStore(path), {}, {quotaEnabled: false})}),
				/blocked: HTTP 429/,
			);

			// A new process: a fresh pacer and a new store over the same file.
			pacer.reset();
			await assert.rejects(
				() => search([recipe], 'q', {engines: ['e'], quota: quotaGate(new QuotaStore(path), {}, {quotaEnabled: false})}),
				/rate limited/,
			);
			assert.equal(server.requests.length, 1, 'the park was persisted without quotas');
		},
	);
});

test('cooldownEnabled false does not persist a park', async () => {
	await withServer(
		{routes: {'/items.json': {status: 429, headers: {'retry-after': '60'}}}},
		async (server) => {
			const {path} = freshStore();
			const recipe = engine('e', `${server.base}/items.json?q={query}`);

			await assert.rejects(
				() => search([recipe], 'q', {engines: ['e'], quota: quotaGate(new QuotaStore(path), {}, {quotaEnabled: true, cooldownEnabled: false})}),
				/blocked: HTTP 429/,
			);

			// A new process: the pacer is fresh and the park was not persisted.
			pacer.reset();
			await assert.rejects(
				() => search([recipe], 'q', {engines: ['e'], quota: quotaGate(new QuotaStore(path), {}, {quotaEnabled: true, cooldownEnabled: false})}),
				/blocked: HTTP 429/,
			);
			assert.equal(server.requests.length, 2, 'no park was persisted');
		},
	);
});

test('quotaEnabled false skips the counter but keeps the store', async () => {
	await withServer(
		{routes: {'/items.json': {body: ITEMS, headers: {'content-type': 'application/json'}}}},
		async (server) => {
			const {store} = freshStore();
			const gate = quotaGate(store, {}, {quotaEnabled: false});
			const recipe = engine('e', `${server.base}/items.json?q={query}`, {limit: 1, window: 'day'});

			await search([recipe], 'q', {engines: ['e'], quota: gate});
			await search([recipe], 'q', {engines: ['e'], quota: gate});
			assert.equal(server.requests.length, 2, 'no quota was reserved');
			assert.ok(!exists(store.path), 'nothing was persisted for the counter');
		},
	);
});

function exists(path) {
	try {
		readFileSync(path);
		return true;
	} catch {
		return false;
	}
}
