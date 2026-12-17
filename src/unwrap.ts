/**
 * Search engines wrap result links in their own redirector. DuckDuckGo's HTML
 * endpoint answers `//duckduckgo.com/l/?uddg=<encoded target>&rut=…`, and the
 * redirector itself answers `400` to a plain HTTP client, so the target has to
 * be decoded from the query string rather than followed. A result whose URL is
 * a redirect is not citable; the decoded one is.
 */

const DUCKDUCKGO = /(^|\.)duckduckgo\.com$/i;

/** The real target behind an engine redirector, or `raw` unchanged. */
export function unwrapRedirect(raw: string): string {
	let url: URL;
	try {
		// A protocol-relative href (`//duckduckgo.com/l/?…`) has no base of its own.
		url = new URL(raw.startsWith('//') ? `https:${raw}` : raw);
	} catch {
		return raw;
	}
	if (!DUCKDUCKGO.test(url.hostname)) return raw;
	if (url.pathname !== '/l/' && url.pathname !== '/l') return raw;
	// `searchParams` decodes the percent-encoding; a malformed value is left as-is.
	const target = url.searchParams.get('uddg');
	if (!target) return raw;
	let decoded: URL;
	try {
		decoded = new URL(target);
	} catch {
		return raw;
	}
	if (decoded.protocol !== 'http:' && decoded.protocol !== 'https:') return raw;
	return decoded.href;
}
