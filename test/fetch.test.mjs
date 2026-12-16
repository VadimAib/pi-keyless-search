import assert from 'node:assert/strict';
import {deflateSync} from 'node:zlib';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {assertPublicUrl, alternateUrlsFor, fetchPage} from '../dist/fetch.js';
import {FetchCache} from '../dist/cache.js';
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
	assert.throws(() => assertPublicUrl('http://[::1]/'), /private host/);
	assert.throws(() => assertPublicUrl('http://[::ffff:127.0.0.1]/'), /private host/);
	assert.throws(() => assertPublicUrl('ftp://example.com/x'), /only http and https/);
	assert.equal(assertPublicUrl('https://example.com/page').hostname, 'example.com');
});

test('a plain-text page is returned as-is', async () => {
	await withServer(
		{routes: {'/notes.txt': {body: 'line one\nline two', headers: {'content-type': 'text/plain; charset=utf-8'}}}},
		async (server) => {
			const page = await fetchPage(`${server.base}/notes.txt`, {allowPrivate: true});
			assert.equal(page.kind, 'text');
			assert.equal(page.title, 'notes.txt');
			assert.equal(page.text, 'line one\nline two');
		},
	);
});

test('a JSON page is returned as text, not stripped', async () => {
	const body = JSON.stringify({answer: 42, nested: {ok: true}});
	await withServer(
		{routes: {'/data.json': {body, headers: {'content-type': 'application/json'}}}},
		async (server) => {
			const page = await fetchPage(`${server.base}/data.json`, {allowPrivate: true});
			assert.equal(page.kind, 'text');
			assert.equal(page.text, body);
		},
	);
});

test('a PDF is text-extracted', async () => {
	const body = pdf('BT /F1 12 Tf 72 720 Td (Hello PDF) Tj ET');
	await withServer(
		{routes: {'/paper.pdf': {body, headers: {'content-type': 'application/pdf'}}}},
		async (server) => {
			const page = await fetchPage(`${server.base}/paper.pdf`, {allowPrivate: true});
			assert.equal(page.kind, 'pdf');
			assert.equal(page.title, 'paper.pdf');
			assert.match(page.text, /Hello PDF/);
		},
	);
});

test('a Flate-compressed PDF content stream is inflated', async () => {
	const body = pdf('BT /F1 12 Tf 72 720 Td (Compressed text) Tj ET', {flate: true});
	await withServer(
		{routes: {'/paper.pdf': {body, headers: {'content-type': 'application/pdf'}}}},
		async (server) => {
			const page = await fetchPage(`${server.base}/paper.pdf`, {allowPrivate: true});
			assert.match(page.text, /Compressed text/);
		},
	);
});

test('a PDF with no text layer says so', async () => {
	const body = pdf('BT ET');
	await withServer(
		{routes: {'/scan.pdf': {body, headers: {'content-type': 'application/pdf'}}}},
		async (server) => {
			await assert.rejects(
				fetchPage(`${server.base}/scan.pdf`, {allowPrivate: true}),
				/no extractable text/,
			);
		},
	);
});

test('PDF magic bytes win over a wrong content type', async () => {
	const body = pdf('BT (Sniffed) Tj ET');
	await withServer(
		{routes: {'/download': {body, headers: {'content-type': 'application/octet-stream'}}}},
		async (server) => {
			const page = await fetchPage(`${server.base}/download`, {allowPrivate: true});
			assert.equal(page.kind, 'pdf');
			assert.match(page.text, /Sniffed/);
		},
	);
});

test('a binary body is refused with its type named', async () => {
	await withServer(
		{routes: {'/image.png': {body: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]), headers: {'content-type': 'image/png'}}}},
		async (server) => {
			await assert.rejects(
				fetchPage(`${server.base}/image.png`, {allowPrivate: true}),
				/cannot read image\/png as text/,
			);
		},
	);
});

test('an encrypted PDF with an empty user password is text-extracted', async () => {
	// The fixture is orimi.com/pdf-test.pdf: RC4-encrypted, empty user password,
	// no ToUnicode CMap. The hand-rolled extractor produced nothing from it;
	// unpdf's real object model does.
	const body = readFileSync(new URL('./fixtures/encrypted.pdf', import.meta.url));
	await withServer(
		{routes: {'/encrypted.pdf': {body, headers: {'content-type': 'application/pdf'}}}},
		async (server) => {
			const page = await fetchPage(`${server.base}/encrypted.pdf`, {allowPrivate: true});
			assert.equal(page.kind, 'pdf');
			assert.match(page.text, /PDF Test File/);
		},
	);
});

test('pdfMaxPages caps how many pages of a PDF are read', async () => {
	const body = pdf(['BT (First page) Tj ET', 'BT (Second page) Tj ET', 'BT (Third page) Tj ET']);
	await withServer(
		{routes: {'/multi.pdf': {body, headers: {'content-type': 'application/pdf'}}}},
		async (server) => {
			const page = await fetchPage(`${server.base}/multi.pdf`, {allowPrivate: true, pdfMaxPages: 2});
			assert.match(page.text, /First page/);
			assert.match(page.text, /Second page/);
			assert.doesNotMatch(page.text, /Third page/);
		},
	);
});

test('an octet-stream body without NUL bytes is read as text', async () => {
	await withServer(
		{routes: {'/file': {body: 'plain bytes', headers: {'content-type': 'application/octet-stream'}}}},
		async (server) => {
			const page = await fetchPage(`${server.base}/file`, {allowPrivate: true});
			assert.equal(page.kind, 'text');
			assert.equal(page.text, 'plain bytes');
		},
	);
});

test('an HTML page comes back as markdown with its main content', async () => {
	await withServer({}, async (server) => {
		const page = await fetchPage(`${server.base}/docs-page.html`, {allowPrivate: true});

		assert.equal(page.title, 'Array.prototype.map() - Docs');
		// The article, not the chrome around it.
		assert.match(page.text, /^# Array\.prototype\.map\(\)$/m);
		assert.doesNotMatch(page.text, /Docs home|Guide|Copyright|String\)/);
		assert.doesNotMatch(page.text, /window\.analytics/);
		// Links keep their absolute URL.
		assert.match(page.text, /\[Array\]\(http:\/\/127\.0\.0\.1:\d+\/js\/reference\/array\)/);
		assert.match(page.text, /\[full reference\]\(https:\/\/developer\.mozilla\.org\//);
		// Code keeps its fence, its language and its indentation.
		assert.match(page.text, /```js\nconst doubled = \[1, 2, 3\]\.map\(\(value\) => \{\n\tif \(value > 1\) \{/);
		// Lists, tables and quotes keep their shape.
		assert.match(page.text, /^- \*\*callbackFn\*\* — a function/m);
		assert.match(page.text, /^\| Method \| Returns \|$/m);
		assert.match(page.text, /^> Mapping does not change the original array\.$/m);
	});
});

test('a header inside the article keeps its title, the page chrome does not', async () => {
	const html = [
		'<html><head><title>Post</title></head><body>',
		'<header class="site"><a href="/">Site home</a></header>',
		'<article><header><h1>Post title</h1><p class="byline">By me</p></header><p>Body text.</p></article>',
		'<footer class="site"><p>Footer line</p></footer>',
		'</body></html>',
	].join('');
	await withServer({routes: {'/post.html': {body: html}}}, async (server) => {
		const page = await fetchPage(`${server.base}/post.html`, {allowPrivate: true});
		assert.match(page.text, /^# Post title$/m);
		assert.match(page.text, /By me/);
		assert.doesNotMatch(page.text, /Site home|Footer line/);
	});
});

test('a long list of short links is dropped as navigation', async () => {
	const languages = Array.from(
		{length: 30},
		(_, index) => `<li><a href="https://example.org/${index}">Lang ${index}</a></li>`,
	).join('');
	const html = `<html><head><title>T</title></head><body><main><h1>Title</h1><ul>${languages}</ul><p>Real content.</p></main></body></html>`;
	await withServer({routes: {'/langs.html': {body: html}}}, async (server) => {
		const page = await fetchPage(`${server.base}/langs.html`, {allowPrivate: true});
		assert.doesNotMatch(page.text, /Lang 0/);
		assert.match(page.text, /Real content\./);
	});
});

test('a short list of links is kept', async () => {
	const html = '<html><head><title>T</title></head><body><main><h1>Title</h1><ul><li><a href="/a">One</a></li><li><a href="/b">Two</a></li></ul></main></body></html>';
	await withServer({routes: {'/short-list.html': {body: html}}}, async (server) => {
		const page = await fetchPage(`${server.base}/short-list.html`, {allowPrivate: true});
		assert.match(page.text, /- \[One\]/);
	});
});

test('a page without a main element falls back to the body', async () => {
	const html = '<html><head><title>Bare</title></head><body><p>Just a paragraph.</p></body></html>';
	await withServer({routes: {'/bare.html': {body: html}}}, async (server) => {
		const page = await fetchPage(`${server.base}/bare.html`, {allowPrivate: true});
		assert.equal(page.title, 'Bare');
		assert.equal(page.text, 'Just a paragraph.');
	});
});

test('a page with no title takes the first heading', async () => {
	const html = '<html><body><main><h1>Heading as title</h1><p>Body.</p></main></body></html>';
	await withServer({routes: {'/no-title.html': {body: html}}}, async (server) => {
		const page = await fetchPage(`${server.base}/no-title.html`, {allowPrivate: true});
		assert.equal(page.title, 'Heading as title');
	});
});

test('maxChars caps the text and marks it truncated', async () => {
	const html = `<html><head><title>T</title></head><body><p>${'word '.repeat(5000)}</p></body></html>`;
	await withServer({routes: {'/page.html': {body: html}}}, async (server) => {
		const url = `${server.base}/page.html`;
		const page = await fetchPage(url, {allowPrivate: true, maxChars: 1000});
		assert.equal(page.truncated, true);
		assert.ok(page.text.endsWith('[truncated]'), 'the text says it was cut');
		assert.ok(page.text.length <= 1000 + '\n\n[truncated]'.length);

		const full = await fetchPage(url, {allowPrivate: true, maxChars: 200_000});
		assert.equal(full.truncated, false);
		assert.doesNotMatch(full.text, /\[truncated\]/);
	});
});

test('a page cached at one cap is not reused for another cap', async () => {
	const html = `<html><head><title>T</title></head><body><p>${'word '.repeat(5000)}</p></body></html>`;
	await withServer({routes: {'/page.html': {body: html}}}, async (server) => {
		const cache = new FetchCache();
		const url = `${server.base}/page.html`;
		const small = await fetchPage(url, {allowPrivate: true, maxChars: 1000, cache});
		const large = await fetchPage(url, {allowPrivate: true, maxChars: 200_000, cache});
		assert.equal(small.truncated, true);
		assert.equal(large.truncated, false);
		assert.equal(server.requests.length, 2, 'the second cap is a different cache entry');
	});
});

test('a repeated fetch of the same URL is answered from the page cache', async () => {
	const html = '<html><head><title>T</title></head><body>Cached body</body></html>';
	await withServer({routes: {'/page.html': {body: html}}}, async (server) => {
		const cache = new FetchCache();
		const url = `${server.base}/page.html`;
		const first = await fetchPage(url, {allowPrivate: true, cache});
		assert.equal(server.requests.length, 1);
		const second = await fetchPage(url, {allowPrivate: true, cache});
		assert.equal(server.requests.length, 1, 'the second call did not hit the network');
		assert.deepEqual(second, first, 'the cached page is the stored answer');
	});
});

test('a cached page expires after the TTL and is refetched', async () => {
	const html = '<html><head><title>T</title></head><body>Body</body></html>';
	await withServer({routes: {'/page.html': {body: html}}}, async (server) => {
		const cache = new FetchCache({ttlMs: 20});
		const url = `${server.base}/page.html`;
		await fetchPage(url, {allowPrivate: true, cache});
		await new Promise((resolve) => setTimeout(resolve, 30));
		await fetchPage(url, {allowPrivate: true, cache});
		assert.equal(server.requests.length, 2, 'the expired entry was refetched');
	});
});

test('a fetch without a cache option never stores anything', async () => {
	const html = '<html><head><title>T</title></head><body>Body</body></html>';
	await withServer({routes: {'/page.html': {body: html}}}, async (server) => {
		await fetchPage(`${server.base}/page.html`, {allowPrivate: true});
		await fetchPage(`${server.base}/page.html`, {allowPrivate: true});
		assert.equal(server.requests.length, 2, 'both calls hit the network');
	});
});

test('alternateUrlsFor maps known Cloudflare hosts to their API mirrors', () => {
	assert.deepEqual(
		alternateUrlsFor(new URL('https://www.npmjs.com/package/cheerio')),
		['https://registry.npmjs.org/cheerio'],
	);
	assert.deepEqual(
		alternateUrlsFor(new URL('https://stackoverflow.com/questions/11227809')),
		['https://api.stackexchange.com/2.3/questions/11227809?filter=withbody&site=stackoverflow'],
	);
	assert.deepEqual(
		alternateUrlsFor(new URL('https://medium.com/@nodejs')),
		['https://medium.com/feed/@nodejs'],
	);
});

test('alternateUrlsFor is empty for unknown hosts and non-matching paths', () => {
	assert.deepEqual(alternateUrlsFor(new URL('https://github.com/cheeriojs/cheerio')), []);
	assert.deepEqual(alternateUrlsFor(new URL('https://www.npmjs.com/other-path')), []);
	assert.deepEqual(alternateUrlsFor(new URL('https://stackoverflow.com/about')), []);
});

test('alternateUrlsFor lists bot-protected hosts even without alternatives', () => {
	assert.deepEqual(alternateUrlsFor(new URL('https://blog.csdn.net/abc/post')), []);
	assert.deepEqual(alternateUrlsFor(new URL('https://zhihu.com/question/123')), []);
	assert.deepEqual(alternateUrlsFor(new URL('https://juejin.cn/post/123')), []);
	assert.deepEqual(alternateUrlsFor(new URL('https://aerith.net/page')), []);
	assert.deepEqual(alternateUrlsFor(new URL('https://ysinc.co.jp/article')), []);
	assert.deepEqual(alternateUrlsFor(new URL('https://habr.com/ru/articles/783012/')), []);
	assert.deepEqual(alternateUrlsFor(new URL('https://vc.ru/posts/123456')), []);
	assert.deepEqual(alternateUrlsFor(new URL('https://practicum.yandex.ru/blog/agile-docs/')), []);
	});

test('a 521 falls back to a configured mirror instead of failing', async () => {
	const originDown = Buffer.from('521 - Web server is down', 'utf8');
	const mirror = JSON.stringify({name: 'cheerio', readme: '# Cheerio'});
	await withServer(
		{
			routes: {
				'/package/cheerio': {status: 521, body: originDown},
				'/cheerio': {body: mirror, headers: {'content-type': 'application/json'}},
			},
		},
		async (server) => {
			const page = await fetchPage(`${server.base}/package/cheerio`, {
				allowPrivate: true,
				alternateUrls: () => [`${server.base}/cheerio`],
			});
			assert.equal(page.kind, 'text');
			assert.match(page.text, /cheerio/);
			assert.equal(server.requests.length, 2, 'the mirror was requested after the 521');
		},
	);
});

test('an access barrier on an unknown host names bot protection and no alternatives', async () => {
	const originDown = Buffer.from('521 - Web server is down', 'utf8');
	await withServer(
		{routes: {'/page': {status: 521, body: originDown}}},
		async (server) => {
			await assert.rejects(
				fetchPage(`${server.base}/page`, {allowPrivate: true}),
				(error) =>
					/refused the request \(HTTP 521\)/.test(error.message) &&
					/Tried alternatives: none configured/.test(error.message),
			);
		},
	);
});

test('a 403 falls back to a configured mirror instead of failing', async () => {
	const blocked = readFileSync(new URL('./fixtures/cloudflare-403.html', import.meta.url));
	const mirror = JSON.stringify({name: 'cheerio', readme: '# Cheerio'});
	await withServer(
		{
			routes: {
				'/package/cheerio': {status: 403, body: blocked},
				'/cheerio': {body: mirror, headers: {'content-type': 'application/json'}},
			},
		},
		async (server) => {
			const page = await fetchPage(`${server.base}/package/cheerio`, {
				allowPrivate: true,
				alternateUrls: () => [`${server.base}/cheerio`],
			});
			assert.equal(page.kind, 'text');
			assert.match(page.text, /"name"/);
			assert.match(page.text, /cheerio/);
			assert.match(page.text, /# Cheerio/);
			assert.equal(server.requests.length, 2, 'the mirror was requested after the 403');
		},
	);
});

test('a 403 with no working mirror names the alternatives in the error', async () => {
	const blocked = readFileSync(new URL('./fixtures/cloudflare-403.html', import.meta.url));
	await withServer(
		{
			routes: {
				'/package/cheerio': {status: 403, body: blocked},
				'/cheerio': {status: 403, body: blocked},
			},
		},
		async (server) => {
			await assert.rejects(
				fetchPage(`${server.base}/package/cheerio`, {
					allowPrivate: true,
					alternateUrls: () => [`${server.base}/cheerio`],
				}),
				(error) =>
					/refused the request \(HTTP 403\)/.test(error.message) &&
					/Tried alternatives/.test(error.message) &&
					/cheerio/.test(error.message),
			);
		},
	);
});

test('a 403 on an unknown host still names bot protection', async () => {
	const blocked = readFileSync(new URL('./fixtures/cloudflare-403.html', import.meta.url));
	await withServer(
		{routes: {'/page': {status: 403, body: blocked}}},
		async (server) => {
			await assert.rejects(
				fetchPage(`${server.base}/page`, {allowPrivate: true}),
				/refused the request \(HTTP 403\)/,
			);
		},
	);
});

/** A minimal PDF with one content stream per entry; `flate` compresses them.
 * Every text-showing page gets a default font resource and a `Tf` operator,
 * which pdfjs requires before a text rendering operator. */
function pdf(content, {flate = false} = {}) {
	const pages = (Array.isArray(content) ? content : [content]).map((text) =>
		/\bTj\b|\bTJ\b/.test(text) && !/\bTf\b/.test(text)
			? text.replace('BT ', 'BT /F1 12 Tf 72 720 Td ', 1)
			: text,
	);
	const objects = [];
	let nextId = 1;
	const catalogId = nextId++;
	const pagesId = nextId++;
	const fontId = nextId++;
	const pageIds = pages.map(() => nextId++);
	const contentIds = pages.map(() => nextId++);
	const kids = pageIds.map((id) => `${id} 0 R`).join(' ');
	objects.push(`%PDF-1.4\n${catalogId} 0 obj\n<< /Type /Catalog /Pages ${pagesId} 0 R >>\nendobj\n`);
	objects.push(`${pagesId} 0 obj\n<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>\nendobj\n`);
	objects.push(`${fontId} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n`);
	pages.forEach((text, i) => {
		const data = flate ? deflateSync(Buffer.from(text, 'latin1')) : Buffer.from(text, 'latin1');
		const filter = flate ? '/Filter /FlateDecode ' : '';
		objects.push(
			`${pageIds[i]} 0 obj\n<< /Type /Page /Parent ${pagesId} 0 R /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentIds[i]} 0 R >>\nendobj\n`,
		);
		objects.push(`${contentIds[i]} 0 obj\n<< ${filter}/Length ${data.length} >>\nstream\n`);
		objects.push(data);
		objects.push('\nendstream\nendobj\n');
	});
	const tail = 'trailer\n<< /Root ' + catalogId + ' 0 R >>\n%%EOF\n';
	return Buffer.concat(
		[...objects.map((o) => (Buffer.isBuffer(o) ? o : Buffer.from(o, 'latin1'))), Buffer.from(tail, 'latin1')],
	);
}

test('embedded __NEXT_DATA__ supplies the title when <title> is missing', async () => {
	const html = '<html><head></head><body>' +
		'<script id="__NEXT_DATA__" type="application/json">' +
		'{"props":{"pageProps":{"title":"Next.js Page Title","description":"A Next.js page"}}}</script>' +
		'<p>Body text</p></body></html>';
	await withServer({routes: {'/page.html': {body: html}}}, async (server) => {
		const page = await fetchPage(`${server.base}/page.html`, {allowPrivate: true});
		assert.equal(page.title, 'Next.js Page Title');
		assert.match(page.text, /A Next\.js page/);
		assert.match(page.text, /Body text/);
	});
});

test('Open Graph meta supplies title and description', async () => {
	const html = '<html><head>' +
		'<meta property="og:title" content="OG Title">' +
		'<meta property="og:description" content="OG description here">' +
		'</head><body><p>Body</p></body></html>';
	await withServer({routes: {'/page.html': {body: html}}}, async (server) => {
		const page = await fetchPage(`${server.base}/page.html`, {allowPrivate: true});
		assert.equal(page.title, 'OG Title');
		assert.match(page.text, /OG description here/);
	});
});

test('application/ld+json supplies headline and description', async () => {
	const html = '<html><head></head><body>' +
		'<script type="application/ld+json">' +
		'{"@type":"Article","headline":"LD Headline","description":"LD description"}</script>' +
		'<p>Body</p></body></html>';
	await withServer({routes: {'/page.html': {body: html}}}, async (server) => {
		const page = await fetchPage(`${server.base}/page.html`, {allowPrivate: true});
		assert.equal(page.title, 'LD Headline');
		assert.match(page.text, /LD description/);
	});
});

test('a 403 names the bot protection and suggests an API, not a retry', async () => {
	await withServer(
		{routes: {'/blocked': {status: 403, body: '<html>Just a moment...</html>'}}},
		async (server) => {
			await assert.rejects(
				fetchPage(`${server.base}/blocked`, {allowPrivate: true}),
				(error) =>
					/refused the request \(HTTP 403\)/.test(error.message) &&
					/blocks non-browser clients/.test(error.message) &&
					/api\.stackexchange\.com/.test(error.message),
			);
		},
	);
});
