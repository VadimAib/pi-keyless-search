/**
 * The HTTP layer: one request with Chrome's header set, a per-request timeout,
 * a connect-time private-address guard, and the status mapping the engine
 * chain relies on.
 *
 * The guard lives in the DNS lookup, not in a pre-flight check: the address
 * that is validated is the address the socket connects to, so a name that
 * changes its answer between a check and the connection (DNS rebinding) is
 * refused rather than followed.
 *
 * Statuses: 202/403/429 mean blocked (a challenge or a quota); 404/410 mean the
 * URL template is wrong; any other non-2xx is a transport failure.
 */

import {lookup as dnsLookup} from 'node:dns';
import type {LookupOptions} from 'node:dns';
import {request as httpRequest} from 'node:http';
import type {IncomingHttpHeaders, RequestOptions} from 'node:http';
import {request as httpsRequest} from 'node:https';
import type {LookupFunction} from 'node:net';
import {BlockList, isIP} from 'node:net';
import {brotliDecompressSync, gunzipSync, inflateRawSync, inflateSync} from 'node:zlib';

export const CHROME_HEADERS: Record<string, string> = {
	'user-agent':
		'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36',
	accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,*/*;q=0.7',
	'accept-language': 'en-US,en;q=0.9',
	'accept-encoding': 'gzip, deflate, br',
	'sec-ch-ua': '"Chromium";v="146", "Not-A.Brand";v="24"',
	'sec-ch-ua-mobile': '?0',
	'sec-ch-ua-platform': '"Windows"',
	'sec-fetch-dest': 'document',
	'sec-fetch-mode': 'navigate',
	'sec-fetch-site': 'none',
	'upgrade-insecure-requests': '1',
};

export type HttpResult = {
	status: number;
	url: string;
	text: string;
	/** The raw response bytes, so a caller can re-decode with a detected charset. */
	bytes: Buffer;
	contentType: string;
};

export class HttpError extends Error {
	constructor(
		readonly kind: 'blocked' | 'recipe' | 'transport' | 'timeout',
		message: string,
		/** For a blocked answer: how long the server asked us to wait, in ms. */
		readonly retryAfterMs?: number,
		/** The status that produced this error, when there is one. */
		readonly status?: number,
	) {
		super(message);
		this.name = 'HttpError';
	}
}

export type HttpOptions = {
	method?: 'GET' | 'POST';
	body?: string;
	headers?: Record<string, string>;
	timeoutMs?: number;
	signal?: AbortSignal;
	/**
	 * Allow connections to private addresses. `true` allows every host (engine
	 * recipes are trusted config); a hostname allows that host only (the
	 * `web_fetch` test seam). Default: `false`.
	 */
	allowPrivate?: boolean | string;
	/** Called with every URL in the redirect chain before it is requested. */
	guardUrl?: (url: URL) => void;
	/**
	 * Called with the response headers of a 2xx hop before the body is read.
	 * Throw to refuse the body (e.g. a binary content type) without downloading it.
	 */
	onHeaders?: (headers: IncomingHttpHeaders, url: string) => void;
	/** Cap on the response body, in bytes. Default 5 MB. */
	maxBytes?: number;
};

const BLOCKED = new Set([202, 403, 429]);
const MISSING = new Set([404, 410]);
const REDIRECT = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;

/** Loopback, private, link-local, CGNAT, multicast and documentation ranges. */
const PRIVATE_RANGES = new BlockList();
for (const [network, prefix] of [
	['0.0.0.0', 8],
	['10.0.0.0', 8],
	['100.64.0.0', 10],
	['127.0.0.0', 8],
	['169.254.0.0', 16],
	['172.16.0.0', 12],
	['192.0.0.0', 24],
	['192.0.2.0', 24],
	['192.168.0.0', 16],
	['198.18.0.0', 15],
	['198.51.100.0', 24],
	['203.0.113.0', 24],
	['224.0.0.0', 4],
	['240.0.0.0', 4],
] as const) {
	PRIVATE_RANGES.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
	['::', 128],
	['::1', 128],
	['64:ff9b::', 96],
	['100::', 64],
	['2001:db8::', 32],
	['fc00::', 7],
	['fe80::', 10],
	['ff00::', 8],
] as const) {
	PRIVATE_RANGES.addSubnet(network, prefix, 'ipv6');
}

/** True for an address that must not be reached from a model-supplied URL. */
export function isPrivateAddress(address: string): boolean {
	const bare = address.replace(/^\[|\]$/g, '');
	const family = isIP(bare);
	if (family === 4) return PRIVATE_RANGES.check(bare, 'ipv4');
	if (family === 6) {
		// `::ffff:127.0.0.1` and `::ffff:7f00:1` are loopback under an IPv6
		// spelling; check the embedded IPv4 address.
		const dotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(bare);
		if (dotted) return PRIVATE_RANGES.check(dotted[1], 'ipv4');
		const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(bare);
		if (hex) {
			const high = parseInt(hex[1], 16);
			const low = parseInt(hex[2], 16);
			return PRIVATE_RANGES.check(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`, 'ipv4');
		}
		return PRIVATE_RANGES.check(bare, 'ipv6');
	}
	return true; // Not an address at all: refuse it.
}

/**
 * A DNS lookup that validates the address it returns. Node calls it while
 * opening the socket, so the check and the connection see the same answer.
 */
function guardedLookup(allowPrivate: boolean | string): LookupFunction {
	return (hostname, options, callback) => {
		const lookupOptions: LookupOptions = {all: true, family: options?.family ?? 0};
		dnsLookup(hostname, lookupOptions, (error, addresses) => {
			if (error) return callback(error, '');
			const list = addresses as {address: string; family: number}[];
			const allowed =
				allowPrivate === true || (typeof allowPrivate === 'string' && hostname === allowPrivate)
					? list
					: list.filter((entry) => !isPrivateAddress(entry.address));
			if (allowed.length === 0) {
				const seen = list.map((entry) => entry.address).join(', ') || 'nothing';
				return callback(
					new Error(`refusing to connect to a private address: ${hostname} resolves to ${seen}`),
					'',
				);
			}
			// Node's happy-eyeballs path asks for every address (`all: true`);
			// the single-address path wants one.
			if (options?.all) return callback(null, allowed);
			callback(null, allowed[0].address, allowed[0].family);
		});
	};
}

type Hop = {
	status: number;
	headers: IncomingHttpHeaders;
	bytes: Buffer;
	location?: string;
};

function requestOnce(
	target: URL,
	init: {
		method: 'GET' | 'POST';
		body?: string;
		headers: Record<string, string>;
		timeoutMs: number;
		signal?: AbortSignal;
		allowPrivate: boolean | string;
		maxBytes: number;
		onHeaders?: (headers: IncomingHttpHeaders, url: string) => void;
	},
): Promise<Hop> {
	return new Promise((resolve, reject) => {
		const headers: Record<string, string> = {...CHROME_HEADERS, ...init.headers};
		if (init.body !== undefined) headers['content-length'] = String(Buffer.byteLength(init.body));
		const timeout = AbortSignal.timeout(init.timeoutMs);
		const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
		const options: RequestOptions = {
			method: init.method,
			headers,
			lookup: guardedLookup(init.allowPrivate),
			signal,
		};
		const request = (target.protocol === 'https:' ? httpsRequest : httpRequest)(target, options);

		request.on('response', (response) => {
			const status = response.statusCode ?? 0;
			const headers = response.headers;
			const location =
				typeof headers.location === 'string' ? headers.location : undefined;
			// A caller can refuse the body from the headers alone, before a byte is read.
			if (status >= 200 && status < 300 && init.onHeaders) {
				try {
					init.onHeaders(headers, target.href);
				} catch (error) {
					response.destroy();
					reject(error);
					return;
				}
			}
			// A redirect or an error body is never used: drain it, do not buffer it.
			if (status < 200 || status >= 300) {
				response.on('end', () => resolve({status, headers, bytes: Buffer.alloc(0), location}));
				response.on('error', (error) => reject(error));
				response.resume();
				return;
			}
			const chunks: Buffer[] = [];
			let size = 0;
			let failure: Error | undefined;
			response.on('data', (chunk: Buffer) => {
				if (failure) return;
				size += chunk.length;
				if (size > init.maxBytes) {
					failure = new Error(`the response is larger than ${init.maxBytes} bytes`);
					response.destroy(failure);
					return;
				}
				chunks.push(chunk);
			});
			response.on('end', () => {
				resolve({
					status,
					headers,
					bytes: Buffer.concat(chunks),
					location,
				});
			});
			response.on('aborted', () => {
				reject(failure ?? new HttpError('transport', `the response from ${target.href} was aborted`));
			});
			response.on('error', (error) => reject(failure ?? error));
		});

		request.on('error', (error: Error) => {
			if (timeout.aborted) {
				return reject(
					new HttpError('timeout', `request to ${target.href} timed out after ${init.timeoutMs} ms`),
				);
			}
			if (init.signal?.aborted) return reject(init.signal.reason ?? error);
			reject(new HttpError('transport', `request to ${target.href} failed: ${error.message}`));
		});

		request.end(init.body);
	});
}

/** Undo the content encoding the server applied, capped at `maxBytes`. */
function decodeBody(
	bytes: Buffer,
	encoding: string | string[] | undefined,
	maxBytes: number,
): Buffer {
	const label = (Array.isArray(encoding) ? encoding.join(',') : encoding ?? '').toLowerCase().trim();
	if (!label || label === 'identity') return bytes;
	try {
		if (label === 'gzip' || label === 'x-gzip') {
			return gunzipSync(bytes, {maxOutputLength: maxBytes});
		}
		if (label === 'deflate') {
			try {
				return inflateSync(bytes, {maxOutputLength: maxBytes});
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') throw error;
				return inflateRawSync(bytes, {maxOutputLength: maxBytes});
			}
		}
		if (label === 'br') return brotliDecompressSync(bytes, {maxOutputLength: maxBytes});
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') {
			throw new HttpError('transport', `the decompressed response is larger than ${maxBytes} bytes`);
		}
		// Leave the body as-is: the caller still sees the raw bytes.
	}
	return bytes;
}

/** How long a blocked answer asked us to wait, from `Retry-After` or the
 * GitHub-style `X-RateLimit-*` pair. */
function retryAfterMs(headers: IncomingHttpHeaders): number | undefined {
	const retryAfter = headers['retry-after'];
	if (typeof retryAfter === 'string') {
		const seconds = Number(retryAfter);
		if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
		const at = Date.parse(retryAfter);
		if (!Number.isNaN(at)) return Math.max(0, at - Date.now());
	}
	const remaining = headers['x-ratelimit-remaining'];
	const reset = headers['x-ratelimit-reset'];
	if (remaining === '0' && typeof reset === 'string') {
		const at = Number(reset) * 1000;
		if (Number.isFinite(at)) return Math.max(0, at - Date.now());
	}
	return undefined;
}

export async function httpGet(rawUrl: string, options: HttpOptions = {}): Promise<HttpResult> {
	const timeoutMs = options.timeoutMs ?? 15_000;
	const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
	const deadline = Date.now() + timeoutMs;
	const allowPrivate = options.allowPrivate ?? false;
	let method = options.method ?? 'GET';
	let body = method === 'POST' ? options.body : undefined;
	let current = new URL(rawUrl);

	for (let hop = 0; ; hop++) {
		options.guardUrl?.(current);
		const remaining = deadline - Date.now();
		if (remaining <= 0) {
			throw new HttpError('timeout', `request to ${rawUrl} timed out after ${timeoutMs} ms`);
		}
		const result = await requestOnce(current, {
			method,
			body,
			headers: options.headers ?? {},
			timeoutMs: remaining,
			signal: options.signal,
			allowPrivate,
			maxBytes,
			onHeaders: options.onHeaders,
		});

		if (REDIRECT.has(result.status) && result.location) {
			if (hop >= MAX_REDIRECTS) {
				throw new HttpError('transport', `too many redirects from ${rawUrl}`);
			}
			const next = new URL(result.location, current);
			if (next.protocol !== 'http:' && next.protocol !== 'https:') {
				throw new HttpError('transport', `redirect to ${next.protocol} from ${rawUrl}`);
			}
			// 303 always drops the body; 301/302 do so for a POST, as browsers do.
			if (result.status === 303 || ((result.status === 301 || result.status === 302) && method === 'POST')) {
				method = 'GET';
				body = undefined;
			}
			current = next;
			continue;
		}

		const bytes = decodeBody(result.bytes, result.headers['content-encoding'], maxBytes);
		const contentType = String(result.headers['content-type'] ?? '');
		const finalUrl = current.href;

		if (BLOCKED.has(result.status)) {
			throw new HttpError(
				'blocked',
				`HTTP ${result.status} from ${finalUrl}`,
				retryAfterMs(result.headers),
				result.status,
			);
		}
		if (MISSING.has(result.status)) {
			throw new HttpError('recipe', `HTTP ${result.status} from ${finalUrl} (is the url template right?)`, undefined, result.status);
		}
		if (result.status < 200 || result.status >= 300) {
			throw new HttpError('transport', `HTTP ${result.status} from ${finalUrl}`, undefined, result.status);
		}
		return {
			status: result.status,
			url: finalUrl,
			text: new TextDecoder('utf-8').decode(bytes),
			bytes,
			contentType,
		};
	}
}

/**
 * Replace the placeholders of a request template: `{query}` (URL-encoded),
 * `{tags}`, `{limit}`, `{page}`. A placeholder the caller does not supply is
 * left as it is, so a recipe that names one without declaring it is visible in
 * the request rather than silently empty. A date range is not a placeholder:
 * it is declared as `dateFilter` and appended by `filters.ts`, so there is one
 * way to apply it.
 */
export function fillTemplate(
	template: string,
	values: {
		query: string;
		tags?: string;
		limit?: number;
		page?: number;
	},
): string {
	let filled = template
		.replaceAll('{query}', encodeURIComponent(values.query))
		.replaceAll('{tags}', values.tags ?? '');
	if (values.limit !== undefined) filled = filled.replaceAll('{limit}', String(values.limit));
	if (values.page !== undefined) filled = filled.replaceAll('{page}', String(values.page));
	return filled;
}
