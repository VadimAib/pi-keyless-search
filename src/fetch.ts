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
 * Known Cloudflare-protected hosts and their public API / feed mirrors.
 * When a page returns 403, these alternatives are tried before giving up.
 * Each entry maps a blocked host to a function that builds alternative URLs
 * from the blocked URL. An empty list means "no known alternative".
 *
 * Kept declarative so an operator can extend the map without touching the
 * HTTP layer. Measured working (200): registry.npmjs.org for npm,
 * api.stackexchange.com for Stack Overflow, medium.com/feed for Medium.
 */
const CLOUDFLARE_ALTERNATES: Record<string, (url: URL) => string[]> = {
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
};

/** Alternatives for a blocked URL, or an empty list when none are known. */
export function alternateUrlsFor(url: URL): string[] {
	const build = CLOUDFLARE_ALTERNATES[url.hostname];
	return build ? build(url) : [];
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
		// A 403 from a bot-protection edge is not a broken URL: try the site's
		// own API or a public mirror before giving up. A plain retry cannot help.
		if (error instanceof HttpError && error.status === 403) {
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
				throw new Error(
					`${url.hostname} refused the request (HTTP 403): the site blocks non-browser clients. ` +
						`Tried alternatives: ${list}. ` +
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
		const parsed = await htmlToMarkdown(decodeHtml(result.bytes, result.contentType), result.url);
		title = parsed.title;
		text = parsed.text;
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
