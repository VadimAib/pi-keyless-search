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

test('a private host is refused before any request', () => {
	assert.throws(() => assertPublicUrl('http://127.0.0.1:5000/'), /private host/);
	assert.throws(() => assertPublicUrl('http://10.0.0.5/'), /private host/);
	assert.throws(() => assertPublicUrl('http://192.168.1.1/'), /private host/);
	assert.throws(() => assertPublicUrl('http://host.local/'), /private host/);
	assert.throws(() => assertPublicUrl('ftp://example.com/x'), /only http and https/);
});
