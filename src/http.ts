/**
 * The HTTP layer: one request with Chrome's header set, a per-request timeout,
 * and the status mapping the engine chain relies on.
 *
 * Statuses: 202/403/429 mean blocked (a challenge or a quota); 404/410 mean the
 * URL template is wrong; any other non-2xx is a transport failure.
 */

export const CHROME_HEADERS: Record<string, string> = {
	'user-agent':
		'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36',
	accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,*/*;q=0.7',
	'accept-language': 'en-US,en;q=0.9',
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
};

const BLOCKED = new Set([202, 403, 429]);
const MISSING = new Set([404, 410]);

export async function httpGet(url: string, options: HttpOptions = {}): Promise<HttpResult> {
	const {method = 'GET', body, headers, timeoutMs = 15_000, signal} = options;
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);	const onAbort = () => controller.abort(signal?.reason);
	signal?.addEventListener('abort', onAbort, {once: true});


	try {
		const response = await fetch(url, {
			method,
			body: method === 'POST' ? body : undefined,
			headers: {...CHROME_HEADERS, ...headers},
			redirect: 'follow',
			signal: controller.signal,
		});
		const buffer = Buffer.from(await response.arrayBuffer());
		const result: HttpResult = {
			status: response.status,
			url: response.url || url,
			text: new TextDecoder('utf-8').decode(buffer),
			bytes: buffer,
			contentType: response.headers.get('content-type') ?? '',
		};
		if (BLOCKED.has(response.status)) {
			throw new HttpError('blocked', `HTTP ${response.status} from ${url}`);
		}
		if (MISSING.has(response.status)) {
			throw new HttpError('recipe', `HTTP ${response.status} from ${url} (is the url template right?)`);
		}
		if (!response.ok) {
			throw new HttpError('transport', `HTTP ${response.status} from ${url}`);
		}
		return result;
	} catch (error) {
		if (error instanceof HttpError) throw error;
		if (controller.signal.aborted) {
			throw new HttpError('timeout', `request to ${url} timed out after ${timeoutMs} ms`);
		}
		throw new HttpError('transport', `request to ${url} failed: ${(error as Error).message}`);
	} finally {
		clearTimeout(timer);
		signal?.removeEventListener('abort', onAbort);
	}
}

/** Replace `{query}`, `{pageno}` and `{lang}` in a template. */
export function fillTemplate(
	template: string,
	values: {query: string; pageno?: number; lang?: string},
): string {
	return template
		.replaceAll('{query}', encodeURIComponent(values.query))
		.replaceAll('{pageno}', String(values.pageno ?? 1))
		.replaceAll('{lang}', values.lang ?? 'en');
}

/**
 * Replace `{field}` placeholders in a template with top-level values from an
 * item object. Missing or non-scalar fields become empty strings.
 */
export function fillItemTemplate(template: string, item: Record<string, unknown>): string {
	return template.replaceAll(/\{([^}]+)\}/g, (_match, key) => {
		const value = item[key];
		return value === null || value === undefined ? '' : String(value);
	});
}
