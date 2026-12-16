import {isIP} from 'node:net';
import {httpGet, isPrivateAddress} from './http.js';
import type {FetchCache} from './cache.js';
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
const MAX_CHARS = 30_000;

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

function decodeEntities(text: string): string {
	return text
		.replaceAll('&nbsp;', ' ')
		.replaceAll('&amp;', '&')
		.replaceAll('&lt;', '<')
		.replaceAll('&gt;', '>')
		.replaceAll('&quot;', '"')
		.replaceAll('&#39;', "'");
}

/** Strip tags and scripts, keep readable text. */
export function htmlToText(html: string): {title: string; text: string} {
	const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '').trim();
	const body = html
		.replace(/<script[\s\S]*?<\/script>/gi, ' ')
		.replace(/<style[\s\S]*?<\/style>/gi, ' ')
		.replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
		.replace(/<!--[\s\S]*?-->/g, ' ')
		.replace(/<\/(p|div|li|h[1-6]|tr|section|article|br)>/gi, '\n')
		.replace(/<br\s*\/?>/gi, '\n')
		.replace(/<[^>]+>/g, ' ');
	return {
		title: decodeEntities(title).replace(/\s+/g, ' '),
		text: decodeEntities(body)
			.replace(/[ \t]+/g, ' ')
			.replace(/\n\s*\n+/g, '\n\n')
			.trim(),
	};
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

/** Fetch a page and return its readable text, with a size cap and an SSRF guard.
 * `allowPrivate` skips the private-host guard; it is a test seam and is never
 * exposed to the model. `pdfMaxPages` caps how many PDF pages are read.
 * `cache`, when given, answers a repeated URL from memory and stores the page. */
export async function fetchPage(
	raw: string,
	options: {timeoutMs?: number; signal?: AbortSignal; allowPrivate?: boolean; pdfMaxPages?: number; cache?: FetchCache} = {},
): Promise<Page> {
	const cached = options.cache?.get(raw);
	if (cached) return cached;
	const url = options.allowPrivate ? new URL(raw) : assertPublicUrl(raw);
	const result = await httpGet(url.href, {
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

	const kind = classify(result.contentType, result.bytes);
	if (kind === 'binary') {
		const type = mediaType(result.contentType) || 'this content';
		throw new Error(`cannot read ${type} as text; web_fetch handles HTML, text, JSON and PDF`);
	}

	let title: string;
	let text: string;
	if (kind === 'html') {
		const parsed = htmlToText(decodeHtml(result.bytes, result.contentType));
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

	const truncated = text.length > MAX_CHARS;
	const page: Page = {
		url: result.url,
		title: title || result.url,
		text: truncated ? `${text.slice(0, MAX_CHARS)}\n\n[truncated]` : text,
		truncated,
		contentType: result.contentType,
		kind,
	};
	options.cache?.set(raw, page);
	return page;
}
