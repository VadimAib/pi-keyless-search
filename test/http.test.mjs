import assert from 'node:assert/strict';
import {gzipSync} from 'node:zlib';
import {test} from 'node:test';
import {httpGet, HttpError, isPrivateAddress} from '../dist/http.js';
import {withServer} from './helpers/server.mjs';

test('a gzip response is decompressed', async () => {
	const body = JSON.stringify({items: [{title: 'compressed'}]});
	await withServer(
		{routes: {'/gzip.json': {body: gzipSync(Buffer.from(body)), headers: {'content-encoding': 'gzip', 'content-type': 'application/json'}}}},
		async (server) => {
			const result = await httpGet(`${server.base}/gzip.json`, {allowPrivate: true});
			assert.equal(result.text, body);
			assert.equal(result.contentType, 'application/json');
		},
	);
});

test('a redirect chain is followed and the final url is reported', async () => {
	await withServer(
		{
			routes: {
				'/a': {status: 302, headers: {location: '/b'}},
				'/b': {status: 301, headers: {location: '/c'}},
				'/c': {body: 'landed'},
			},
		},
		async (server) => {
			const result = await httpGet(`${server.base}/a`, {allowPrivate: true});
			assert.equal(result.url, `${server.base}/c`);
			assert.equal(result.text, 'landed');
		},
	);
});

test('a redirect loop is capped', async () => {
	await withServer(
		{routes: {'/loop': {status: 302, headers: {location: '/loop'}}}},
		async (server) => {
			await assert.rejects(httpGet(`${server.base}/loop`, {allowPrivate: true}), /too many redirects/);
		},
	);
});

test('a name that resolves to a private address is refused at connect time', async () => {
	await withServer({routes: {'/page': {body: 'secret'}}}, async (server) => {
		// `localhost` resolves to 127.0.0.1/::1; the guard runs inside the DNS
		// lookup, so the request never reaches the socket.
		await assert.rejects(
			httpGet(`http://localhost:${server.port}/page`),
			/refusing to connect to a private address/,
		);
		assert.equal(server.requests.length, 0);
	});
});

test('the happy-eyeballs lookup path receives the allowed address array', async () => {
	// Node's autoSelectFamily calls lookup with `all: true` and expects an
	// array of {address, family}; returning a single address breaks the
	// connection with "Invalid IP address: undefined".
	await withServer({routes: {'/page': {body: 'ok'}}}, async (server) => {
		const result = await httpGet(`http://localhost:${server.port}/page`, {allowPrivate: true});
		assert.equal(result.text, 'ok');
	});
});

test('a blocked answer carries the retry delay from Retry-After', async () => {
	await withServer(
		{routes: {'/limited': {status: 429, headers: {'retry-after': '7'}}}},
		async (server) => {
			await assert.rejects(httpGet(`${server.base}/limited`, {allowPrivate: true}), (error) => {
				assert.ok(error instanceof HttpError);
				assert.equal(error.kind, 'blocked');
				assert.equal(error.retryAfterMs, 7000);
				return true;
			});
		},
	);
});

test('a blocked answer carries the retry delay from X-RateLimit-Reset', async () => {
	const reset = Math.floor(Date.now() / 1000) + 30;
	await withServer(
		{routes: {'/limited': {status: 403, headers: {'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset)}}}},
		async (server) => {
			await assert.rejects(httpGet(`${server.base}/limited`, {allowPrivate: true}), (error) => {
				assert.equal(error.kind, 'blocked');
				assert.ok(error.retryAfterMs > 25_000 && error.retryAfterMs <= 30_000, String(error.retryAfterMs));
				return true;
			});
		},
	);
});

test('a body over the cap is refused while it streams', async () => {
	await withServer({routes: {'/big': {body: 'x'.repeat(100)}}}, async (server) => {
		await assert.rejects(
			httpGet(`${server.base}/big`, {allowPrivate: true, maxBytes: 10}),
			/larger than 10 bytes/,
		);
	});
});

test('a decompressed body over the cap is refused', async () => {
	// ~200 KB of text compresses to a few hundred bytes, so the streaming cap
	// does not fire; the decompression cap must.
	const bomb = gzipSync(Buffer.alloc(200_000, 0x41));
	await withServer(
		{routes: {'/bomb': {body: bomb, headers: {'content-encoding': 'gzip', 'content-type': 'text/plain'}}}},
		async (server) => {
			await assert.rejects(
				httpGet(`${server.base}/bomb`, {allowPrivate: true, maxBytes: 10_000}),
				/decompressed response is larger than 10000 bytes/,
			);
		},
	);
});

test('onHeaders refuses a body before the size cap is reached', async () => {
	await withServer(
		{routes: {'/big': {body: 'x'.repeat(1000), headers: {'content-type': 'image/png'}}}},
		async (server) => {
			// The body is 1000 bytes and the cap is 10: reaching the cap would mean
			// the body was read. The header refusal must win.
			await assert.rejects(
				httpGet(`${server.base}/big`, {
					allowPrivate: true,
					maxBytes: 10,
					onHeaders: (headers) => {
						if (String(headers['content-type']).startsWith('image/')) {
							throw new Error('refused by header');
						}
					},
				}),
				/refused by header/,
			);
		},
	);
});

test('private address ranges are recognised, public ones are not', () => {
	for (const address of [
		'127.0.0.1',
		'10.1.2.3',
		'172.16.0.1',
		'172.31.255.255',
		'192.168.1.1',
		'169.254.1.1',
		'100.64.0.1',
		'0.0.0.0',
		'::1',
		'fe80::1',
		'fc00::1',
		'::ffff:127.0.0.1',
		'::ffff:7f00:1',
	]) {
		assert.equal(isPrivateAddress(address), true, address);
	}
	for (const address of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700::1111', '::ffff:8.8.8.8']) {
		assert.equal(isPrivateAddress(address), false, address);
	}
});
