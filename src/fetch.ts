import {isIP} from 'node:net';
import {httpGet, HttpError, isPrivateAddress} from './http.js';
import {FetchCache} from './cache.js';
import {htmlToMarkdown} from './markdown.js';
import {pdfToText} from './pdf.js';

export type Page = {
	url: string;
	title: string;
	text: string;
	truncated: boolean;
	contentType: string;
	/** How the body was read: HTML, plain text (incl. JSON/XML), or PDF. */
	kind: 'html' | 'text' | 'pdf';
};

const MAX_BYTES = 5 * 1024 * 1024;
/** Default cap on the returned text, in characters. */
const DEFAULT_MAX_CHARS = 30_000;
const MIN_CHARS = 1_000;
const MAX_CHARS_LIMIT = 200_000;

/** Clamp a requested text cap into a range that is useful and bounded. */
export function clampMaxChars(value: number | undefined): number {
	if (value === undefined || !Number.isFinite(value)) return DEFAULT_MAX_CHARS;
	return Math.min(MAX_CHARS_LIMIT, Math.max(MIN_CHARS, Math.trunc(value)));
}

/** Hosts that must never be fetched: loopback, private ranges, link-local, `.local`. */
const PRIVATE_NAME = /^(localhost|.*\.(local|internal|localhost))$/i;

export function assertPublicUrl(raw: string): URL {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new Error(`not a URL: ${raw}`);
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:') {
		throw new Error(`only http and https are fetched, not ${url.protocol}`);
	}
	const host = url.hostname.replace(/^\[|\]$/g, '');
	if ((isIP(host) !== 0 && isPrivateAddress(host)) || PRIVATE_NAME.test(host)) {
		throw new Error(`refusing to fetch a private host: ${url.hostname}`);
	}
	return url;
}

/**
 * Decode the charset label a page declares: first the Content-Type header,
 * then a <meta> tag in the document head. The meta tag itself is ASCII, so
 * it decodes reliably even when the rest of the page uses another charset.
 */
function detectCharset(bytes: Buffer, contentType: string): string | undefined {
	const fromHeader = /charset=\s*["']?([a-z0-9.-]+)/i.exec(contentType);
	if (fromHeader) return fromHeader[1].toLowerCase();
	const head = bytes.subarray(0, 4096).toString('latin1');
	const meta =
		/<meta[^>]+charset=["']?([a-z0-9-]+)/i.exec(head) ??
		/<meta[^>]+content=["'][^"']*?charset=["']?([a-z0-9-]+)/i.exec(head);
	return meta?.[1]?.toLowerCase();
}

/** Decode page bytes with the charset the page declares, else UTF-8. */
function decodeHtml(bytes: Buffer, contentType: string): string {
	const label = detectCharset(bytes, contentType);
	if (label && label !== 'utf-8') {
		try {
			return new TextDecoder(label).decode(bytes);
		} catch {
			// Unknown label: fall through to UTF-8.
		}
	}
	return new TextDecoder('utf-8').decode(bytes);
}

/** Decode a text body: the header charset, else UTF-8. */
function decodeText(bytes: Buffer, contentType: string): string {
	const label = /charset=\s*["']?([a-z0-9.-]+)/i.exec(contentType)?.[1]?.toLowerCase();
	if (label && label !== 'utf-8') {
		try {
			return new TextDecoder(label).decode(bytes);
		} catch {
			// Unknown label: fall through to UTF-8.
		}
	}
	return new TextDecoder('utf-8').decode(bytes);
}

const HTML_TYPES = new Set(['text/html', 'application/xhtml+xml']);
const TEXT_TYPES = new Set([
	'application/json',
	'application/xml',
	'application/rss+xml',
	'application/atom+xml',
	'application/ld+json',
	'application/javascript',
	'application/x-javascript',
	'application/x-ndjson',
	'application/yaml',
	'application/x-yaml',
]);

function mediaType(contentType: string): string {
	return contentType.split(';')[0].trim().toLowerCase();
}

/**
 * Content types that are certainly binary, so the body can be refused from the
 * headers alone. `application/octet-stream` is deliberately absent: its magic
 * bytes may say PDF or text, and `classify` must see them.
 */
const BINARY_TYPES = new Set([
	'application/zip',
	'application/gzip',
	'application/x-gzip',
	'application/x-tar',
	'application/x-7z-compressed',
	'application/x-rar-compressed',
	'application/vnd.rar',
	'application/x-bzip2',
	'application/x-xz',
	'application/zstd',
	'application/wasm',
	'application/msword',
	'application/vnd.ms-excel',
	'application/vnd.ms-powerpoint',
	'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
	'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
	'application/vnd.openxmlformats-officedocument.presentationml.presentation',
	'application/vnd.oasis.opendocument.text',
	'application/vnd.oasis.opendocument.spreadsheet',
	'application/vnd.oasis.opendocument.presentation',
]);

function clearlyBinary(type: string): boolean {
	return (
		type.startsWith('image/') ||
		type.startsWith('audio/') ||
		type.startsWith('video/') ||
		type.startsWith('font/') ||
		BINARY_TYPES.has(type)
	);
}

/** Decide how to read the body. The magic bytes win over a wrong header. */
function classify(contentType: string, bytes: Buffer): Page['kind'] | 'binary' {
	if (bytes.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
	const type = mediaType(contentType);
	if (HTML_TYPES.has(type)) return 'html';
	if (type === 'application/pdf') return 'pdf';
	if (type.startsWith('text/') || TEXT_TYPES.has(type) || type.endsWith('+json') || type.endsWith('+xml')) {
		return 'text';
	}
	if (!type || type === 'application/octet-stream' || type === 'binary/octet-stream') {
		const head = bytes.subarray(0, 1024).toString('latin1');
		if (/^\s*(<!doctype html|<html)/i.test(head)) return 'html';
		if (!head.includes('\u0000')) return 'text';
	}
	return 'binary';
}

/**
 * Extract embedded page data from HTML: `window.__NEXT_DATA__`,
 * `<script type="application/ld+json">`, and Open Graph / Twitter meta tags.
 * Returns a title and/or description when the page embeds them but the
 * `<title>` tag is missing or empty — typical of JS-rendered sites (Next.js,
 * React, etc.). No new dependencies: plain regex + `JSON.parse` over the
 * already-downloaded HTML.
 */
function extractEmbedded(html: string): {title?: string; description?: string} {
	const out: {title?: string; description?: string} = {};

	// window.__NEXT_DATA__ — Next.js / React embedded state.
	const nextMatch =
		/<script[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i.exec(html);
	if (nextMatch) {
		try {
			const data = JSON.parse(nextMatch[1]);
			const page = data?.props?.pageProps ?? data?.props ?? data;
			if (!out.title && page?.title) out.title = String(page.title);
			if (!out.description && (page?.description || page?.excerpt || page?.metaDescription)) {
				out.description = String(page.description ?? page.excerpt ?? page.metaDescription);
			}
		} catch {
			// Invalid JSON: ignore.
		}
	}

	// <script type="application/ld+json"> — JSON-LD, e.g. Article, Product.
	for (const m of html.matchAll(
		/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
	)) {
		try {
			const data = JSON.parse(m[1]);
			const items = Array.isArray(data) ? data : [data];
			for (const item of items) {
				if (!out.title && (item?.headline || item?.title || item?.name)) {
					out.title = String(item.headline ?? item.title ?? item.name);
				}
				if (!out.description && item?.description) {
					out.description = String(item.description);
				}
				if (out.title && out.description) break;
			}
		} catch {
			// Invalid JSON: ignore.
		}
		if (out.title && out.description) break;
	}

	// Open Graph and Twitter meta tags.
	for (const m of html.matchAll(
		/<meta[^>]+?property=["'](?:og:|twitter:)(title|description|site_name)["'][^>]+?content=["']([^"']*)["'][^>]*>/gi,
	)) {
		const key = m[1].toLowerCase();
		const value = m[2];
		if (key === 'title' && !out.title) out.title = value;
		else if (key === 'description' && !out.description) out.description = value;
		if (out.title && out.description) break;
	}

	return out;
}

/** A readable title for a body that has none of its own. */
function titleFromUrl(url: URL): string {
	const last = url.pathname.split('/').filter(Boolean).pop();
	if (last) {
		try {
			return decodeURIComponent(last);
		} catch {
			return last;
		}
	}
	return url.hostname;
}

/**
 * Hosts behind bot protection or other access barriers, and their public API /
 * feed mirrors. When a page cannot be fetched directly, these alternatives are
 * tried before giving up. Each entry maps a host to a function that builds
 * alternative URLs from the blocked URL. An empty list means "no known
 * alternative" — the host is still listed so the error can name it.
 *
 * Kept declarative so an operator can extend the map without touching the
 * HTTP layer. Measured working (200): registry.npmjs.org for npm,
 * api.stackexchange.com for Stack Overflow, medium.com/feed for Medium.
 */
const BOT_PROTECTION_ALTERNATES: Record<string, (url: URL) => string[]> = {
	'www.npmjs.com': (url) => {
		const m = /^\/package\/([^/?#]+)$/.exec(url.pathname);
		if (!m) return [];
		return [`https://registry.npmjs.org/${m[1]}`];
	},
	'stackoverflow.com': (url) => {
		const m = /^\/questions\/(\d+)$/.exec(url.pathname);
		if (!m) return [];
		return [`https://api.stackexchange.com/2.3/questions/${m[1]}?filter=withbody&site=stackoverflow`];
	},
	'medium.com': (url) => {
		const m = /^\/@([^/?#]+)$/.exec(url.pathname);
		if (!m) return [];
		return [`https://medium.com/feed/@${m[1]}`];
	},
	// CSDN: статьи за антибот-защитой, публичного keyless API для произвольной
	// статьи нет. Пустой список — явно фиксирует, что альтернативы не connues.
	'blog.csdn.net': () => [],
	// Zhihu: ответы требуют JS или авторизации, keyless API нет.
	'zhihu.com': () => [],
	// Juejin: статьи требуют JS и специальных заголовков, keyless API нет.
	'juejin.cn': () => [],
	// aerith.net: истёкший сертификат, TLS-соединение отказывается.
	'aerith.net': () => [],
	// ysinc.co.jp: соединение сбрасывается (ECONNRESET), сетевая проблема.
	'ysinc.co.jp': () => [],
	// habr.com: статьи за антибот-защитой; публичного keyless-перехода на
	// отдельную статью нет (хаб-корм https://habr.com/ru/rss/hubs/{alias}/
	// существует, но раздел не вычленить из URL статьи).
	'habr.com': () => [],
	// vc.ru: посты за защитой; общий RSS https://vc.ru/rss существует, но не
	// привязан к конкретному посту.
	'vc.ru': () => [],
	// practicum.yandex.ru: блог Практикума; keyless API или зеркала не найдено.
	'practicum.yandex.ru': () => [],
};

/** Alternatives for a blocked URL, or an empty list when none are known. */
export function alternateUrlsFor(url: URL): string[] {
	const build = BOT_PROTECTION_ALTERNATES[url.hostname];
	return build ? build(url) : [];
}

/** True when the error looks like bot protection or a temporary access
 * barrier, so a known API / mirror alternative is worth trying before giving
 * up. Covers 403/429/202 (blocked), Cloudflare 521 (origin unreachable), and
 * certificate / connection failures (expired cert, ECONNRESET). */
function isAccessBarrier(error: unknown): boolean {
	if (!(error instanceof HttpError)) return false;
	if (error.kind === 'blocked') return true;
	if (error.status === 521) return true;
	const message = error.message;
	return (
		/CERT|certificate|expired/i.test(message) ||
		/ECONNRESET|connection.*(refused|reset|timed out)|ETIMEDOUT/i.test(message)
	);
}

/** Fetch a page and return its readable text, with a size cap and an SSRF guard.
 * `allowPrivate` skips the private-host guard; it is a test seam and is never
 * exposed to the model. `pdfMaxPages` caps how many PDF pages are read.
 * `maxChars` caps the returned text; the text ends with `[truncated]` when the
 * cap was hit. `cache`, when given, answers a repeated URL from memory and
 * stores the page. */
export async function fetchPage(
	raw: string,
	options: {
		timeoutMs?: number;
		signal?: AbortSignal;
		allowPrivate?: boolean;
		pdfMaxPages?: number;
		maxChars?: number;
		cache?: FetchCache;
		/**
		 * Test seam: overrides the built-in Cloudflare mirror map. Not part of
		 * the web_fetch API; defaults to `alternateUrlsFor`.
		 */
		alternateUrls?: (url: URL) => string[];
	} = {},
): Promise<Page> {
	const maxChars = clampMaxChars(options.maxChars);
	const cached = options.cache?.get(FetchCache.key(raw, maxChars));
	if (cached) return cached;
	const url = options.allowPrivate ? new URL(raw) : assertPublicUrl(raw);
	const alternates = (options.alternateUrls ?? alternateUrlsFor)(url);
	let result: Awaited<ReturnType<typeof httpGet>> | undefined;
	try {
		result = await httpGet(url.href, {
			timeoutMs: options.timeoutMs,
			signal: options.signal,
			maxBytes: MAX_BYTES,
			// The guard checks the address at connect time, so a redirect to a
			// public name that resolves to a private address is refused too. The
			// test seam excuses the original loopback host only.
			allowPrivate: options.allowPrivate ? url.hostname : false,
			guardUrl: (hop) => {
				if (!options.allowPrivate || hop.hostname !== url.hostname) assertPublicUrl(hop.href);
			},
			// Refuse a certainly-binary body from the headers, before it is downloaded.
			onHeaders: (headers) => {
				const type = mediaType(String(headers['content-type'] ?? ''));
				if (clearlyBinary(type)) {
					throw new Error(`cannot read ${type} as text; web_fetch handles HTML, text, JSON and PDF`);
				}
			},
		});
	} catch (error) {
		// A bot-protection or access-barrier answer is not a broken URL: try
		// the site's own API or a public mirror before giving up. A plain retry
		// cannot help. Covers 403/429/202 (blocked), Cloudflare 521
		// (origin unreachable), and certificate / connection failures.
		if (isAccessBarrier(error)) {
			// isAccessBarrier narrowed `error` to HttpError inside itself, but
			// TypeScript does not carry that narrowing here: assert it again.
			const httpError = error as HttpError;
			let lastError: Error | undefined;
			for (const alt of alternates) {
				const altHost = new URL(alt).hostname;
				try {
					result = await httpGet(alt, {
						timeoutMs: options.timeoutMs,
						signal: options.signal,
						maxBytes: MAX_BYTES,
						allowPrivate: options.allowPrivate ? altHost : false,
						// Each alternate host is re-guarded independently: when a
						// private test seam is in force, only that alternate host
						// is excused from the public-address check.
						guardUrl: (hop) => {
							if (!options.allowPrivate || hop.hostname !== altHost) assertPublicUrl(hop.href);
						},
						onHeaders: (headers) => {
							const type = mediaType(String(headers['content-type'] ?? ''));
							if (clearlyBinary(type)) {
								throw new Error(`cannot read ${type} as text; web_fetch handles HTML, text, JSON and PDF`);
							}
						},
					});
					break;
				} catch (err) {
					lastError = err as Error;
				}
			}
			if (result === undefined) {
				const list = alternates.join(', ') || 'none configured';
				const status = httpError.status ?? 'access barrier';
				throw new Error(
					`${url.hostname} refused the request (HTTP ${status}): the site blocks non-browser clients ` +
						`or is otherwise unreachable. Tried alternatives: ${list}. ` +
						'Try the site\'s own API or a mirror (e.g. registry.npmjs.org for npm, ' +
						'api.stackexchange.com for Stack Overflow), or another source',
				);
			}
		} else {
			throw error;
		}
	}
	if (result === undefined) {
		throw new Error(`unreachable: fetchPage returned no result for ${raw}`);
	}

	const kind = classify(result.contentType, result.bytes);
	if (kind === 'binary') {
		const type = mediaType(result.contentType) || 'this content';
		throw new Error(`cannot read ${type} as text; web_fetch handles HTML, text, JSON and PDF`);
	}

	let title: string;
	let text: string;
	if (kind === 'html') {
		const html = decodeHtml(result.bytes, result.contentType);
		const parsed = await htmlToMarkdown(html, result.url);
		title = parsed.title;
		text = parsed.text;
		// JS-сайты часто оставляют <title> пустым, но’embедят заголовок и
		// описание в __NEXT_DATA__, JSON-LD или Open Graph meta. Берём их,
		// если свой заголовок не нашёлся.
		if (!title || title === result.url) {
			const embedded = extractEmbedded(html);
			if (embedded.title) title = embedded.title;
			if (embedded.description && text && !text.includes(embedded.description)) {
				text = `${embedded.description}\n\n${text}`.trim();
			} else if (embedded.description && !text) {
				text = embedded.description;
			}
		}
	} else if (kind === 'pdf') {
		title = titleFromUrl(new URL(result.url));
		text = await pdfToText(result.bytes, {maxPages: options.pdfMaxPages});
		if (!text) {
			throw new Error('the PDF has no extractable text (a scanned image with no text layer)');
		}
	} else {
		title = titleFromUrl(new URL(result.url));
		text = decodeText(result.bytes, result.contentType).trim();
	}

	const truncated = text.length > maxChars;
	const page: Page = {
		url: result.url,
		title: title || result.url,
		text: truncated ? `${text.slice(0, maxChars)}\n\n[truncated]` : text,
		truncated,
		contentType: result.contentType,
		kind,
	};
	options.cache?.set(FetchCache.key(raw, maxChars), page);
	return page;
}
