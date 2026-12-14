import assert from 'node:assert/strict';
import {test} from 'node:test';
import {assertPublicUrl, fetchPage} from '../dist/fetch.js';
import {withServer} from './helpers/server.mjs';

test('a page comes back as readable text with its title', async () => {
	const html = '<html><head><title>The &amp; Page</title></head><body><h1>Headline</h1><p>Body text</p><script>var x=1</script></body></html>';
	await withServer({routes: {'/page.html': {body: html}}}, async (server) => {
		const page = await fetchPage(`${server.base}/page.html`, {allowPrivate: true});
		assert.equal(page.title, 'The & Page');
		assert.match(page.text, /Headline/);
		assert.match(page.text, /Body text/);
		assert.doesNotMatch(page.text, /var x=1/);
		assert.equal(page.truncated, false);
	});
});

test('fetchPage refuses a private host unless allowPrivate is set', async () => {
	const html = '<html><head><title>T</title></head><body>Body</body></html>';
	await withServer({routes: {'/page.html': {body: html}}}, async (server) => {
		await assert.rejects(fetchPage(`${server.base}/page.html`), /private host/);
		await assert.rejects(fetchPage(`${server.base}/page.html`, {allowPrivate: false}), /private host/);
		const page = await fetchPage(`${server.base}/page.html`, {allowPrivate: true});
		assert.equal(page.url, `${server.base}/page.html`);
		assert.match(page.text, /Body/);
	});
});

test('a windows-1251 page is decoded from the Content-Type charset', async () => {
	// cp1251 bytes for "Привет", carried as latin1 code points so the
	// fixture is raw bytes.
	const bytes = Buffer.from(
		'<html><head><title>T</title></head><body>\u00CF\u00F0\u00E8\u00E2\u00E5\u00F2</body></html>',
		'latin1',
	);
	await withServer(
		{routes: {'/win.html': {body: bytes, headers: {'content-type': 'text/html; charset=windows-1251'}}}},
		async (server) => {
			const page = await fetchPage(`${server.base}/win.html`, {allowPrivate: true});
			assert.match(page.text, /Привет/);
		},
	);
});

test('a windows-1251 page is decoded from its meta tag', async () => {
	const bytes = Buffer.from(
		'<html><head><meta charset="windows-1251"><title>T</title></head><body>\u00CF\u00F0\u00E8</body></html>',
		'latin1',
	);
	await withServer(
		{routes: {'/win.html': {body: bytes, headers: {'content-type': 'text/html'}}}},
		async (server) => {
			const page = await fetchPage(`${server.base}/win.html`, {allowPrivate: true});
			assert.match(page.text, /При/);
		},
	);
});

test('a gbk page is decoded from its meta tag', async () => {
	// gbk bytes for "中文".
	const bytes = Buffer.from(
		'<html><head><meta charset="gbk"><title>T</title></head><body>\u00D6\u00D0\u00CE\u00C4</body></html>',
		'latin1',
	);
	await withServer(
		{routes: {'/cn.html': {body: bytes, headers: {'content-type': 'text/html'}}}},
		async (server) => {
			const page = await fetchPage(`${server.base}/cn.html`, {allowPrivate: true});
			assert.match(page.text, /中文/);
		},
	);
});

test('a redirect that stays on the same host follows through', async () => {
	const target = '<html><head><title>T</title></head><body>Body</body></html>';
	await withServer(
		{
			routes: {
				'/redir.html': (url) => ({status: 302, headers: {location: `${url.origin}/page.html`}}),
				'/page.html': {body: target},
			},
		},
		async (server) => {
			const page = await fetchPage(`${server.base}/redir.html`, {allowPrivate: true});
			assert.equal(page.url, `${server.base}/page.html`);
			assert.match(page.text, /Body/);
		},
	);
});

test('a redirect onto a different host is re-checked', async () => {
	await withServer(
		{
			routes: {
				// 0.0.0.0 is the same loopback IP under a different name:
				// a public page can use it to probe a "different" host.
				'/redir.html': (url) => ({
					status: 302,
					headers: {location: `http://0.0.0.0:${new URL(url.href).port}/page.html`},
				}),
				'/page.html': {body: 'should never be read'},
			},
		},
		async (server) => {
			await assert.rejects(
				fetchPage(`${server.base}/redir.html`, {allowPrivate: true}),
				/private host/,
			);
		},
	);
});

test('a private host is refused before any request', () => {
	assert.throws(() => assertPublicUrl('http://127.0.0.1:5000/'), /private host/);
	assert.throws(() => assertPublicUrl('http://10.0.0.5/'), /private host/);
	assert.throws(() => assertPublicUrl('http://192.168.1.1/'), /private host/);
	assert.throws(() => assertPublicUrl('http://host.local/'), /private host/);
	assert.throws(() => assertPublicUrl('ftp://example.com/x'), /only http and https/);
});
