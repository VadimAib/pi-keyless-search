import {httpGet} from './http.js';

export type Page = {
	url: string;
	title: string;
	text: string;
	truncated: boolean;
};

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_CHARS = 30_000;

/** Hosts that must never be fetched: loopback, private ranges, link-local, `.local`. */
const PRIVATE_HOST = /^(localhost|127\.|0\.0\.0\.0|\[?::1\]?|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/i;
const PRIVATE_SUFFIX = /\.(local|internal|localhost)$/i;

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
	if (PRIVATE_HOST.test(url.hostname) || PRIVATE_SUFFIX.test(url.hostname)) {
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

/** Fetch a page and return its readable text, with a size cap and an SSRF guard.
 * `allowPrivate` skips the private-host guard; it is a test seam and is never
 * exposed to the model. */
export async function fetchPage(
	raw: string,
	options: {timeoutMs?: number; signal?: AbortSignal; allowPrivate?: boolean} = {},
): Promise<Page> {
	const url = options.allowPrivate ? new URL(raw) : assertPublicUrl(raw);
	const {text: html, url: finalUrl} = await httpGet(url.href, {
		timeoutMs: options.timeoutMs,
		signal: options.signal,
	});
	if (html.length > MAX_BYTES) {
		throw new Error(`the page is larger than ${MAX_BYTES} bytes`);
	}
	const {title, text} = htmlToText(html);
	const truncated = text.length > MAX_CHARS;
	return {
		url: finalUrl,
		title: title || finalUrl,
		text: truncated ? `${text.slice(0, MAX_CHARS)}\n\n[truncated]` : text,
		truncated,
	};
}
