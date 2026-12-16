/**
 * HTML to Markdown for `web_fetch`.
 *
 * The page is parsed with cheerio (already a dependency, imported lazily) and
 * the main content is picked before rendering: navigation, headers, footers,
 * sidebars and scripts are dropped, so the model reads the article and not the
 * chrome around it. Links keep their absolute URL, code keeps its indentation
 * and gets a fence, lists and tables keep their shape.
 *
 * Why not `@mozilla/readability` + `turndown`: Readability needs a DOM
 * implementation (jsdom or linkedom), which is megabytes on top of the 2.5 MB
 * the package already ships, and the two packages together would outweigh the
 * whole extension. The rules below cover the shapes that matter for reading a
 * page; anything unrecognised falls back to its text.
 */

/** The slice of a domhandler node this module walks. */
type DomNode = {
	type: string;
	name?: string;
	data?: string;
	attribs?: Record<string, string>;
	children?: DomNode[];
};

/** Elements that are never part of the readable page, wherever they sit. */
const NOISE = [
	'script',
	'style',
	'noscript',
	'template',
	'svg',
	'canvas',
	'iframe',
	'object',
	'embed',
	'form',
	'button',
	'input',
	'select',
	'textarea',
	'nav',
	'aside',
	'[role="navigation"]',
	'[role="complementary"]',
	'[aria-hidden="true"]',
	'[hidden]',
	'.nav',
	'.navbar',
	'.sidebar',
	'.menu',
	'.breadcrumb',
	'.breadcrumbs',
	'.cookie',
	'.cookies',
	'.advert',
	'.advertisement',
	'.ads',
	'.share',
	'.social',
	'.skip-link',
].join(', ');

/**
 * Page chrome, removed only when the whole body is rendered: an `<article>`
 * often has its own `<header>` with the title and its own `<footer>` with the
 * tags, and those belong to the article.
 */
const PAGE_CHROME = [
	'header',
	'footer',
	'[role="banner"]',
	'[role="contentinfo"]',
].join(', ');

/** Candidates for the main content, most specific first. */
const MAIN_SELECTORS = ['article', 'main', '[role="main"]', '#content', '.content', '#main', '.main'];

const HEADINGS: Record<string, number> = {h1: 1, h2: 2, h3: 3, h4: 4, h5: 5, h6: 6};

function textOf(node: DomNode): string {
	if (node.type === 'text') return node.data ?? '';
	if (node.type !== 'tag') return '';
	return (node.children ?? []).map(textOf).join('');
}

function collect(node: DomNode, name: string, found: DomNode[] = []): DomNode[] {
	for (const child of node.children ?? []) {
		if (child.type === 'tag' && child.name === name) found.push(child);
		collect(child, name, found);
	}
	return found;
}

function resolveUrl(raw: string, baseUrl: string): string | undefined {
	if (/^(data|javascript|about):/i.test(raw)) return undefined;
	try {
		return new URL(raw, baseUrl).href;
	} catch {
		return raw;
	}
}

/** A link to a fragment of the page itself: a heading anchor, a table of
 * contents entry. Rendering it as a link only adds noise. */
function isSamePageFragment(href: string, baseUrl: string): boolean {
	if (href.startsWith('#')) return true;
	try {
		const target = new URL(href, baseUrl);
		const base = new URL(baseUrl);
		return (
			target.hash !== '' &&
			target.origin === base.origin &&
			target.pathname === base.pathname &&
			target.search === base.search
		);
	} catch {
		return false;
	}
}

/** The longest run of backticks in `text`, so a fence cannot be closed early. */
function longestBacktickRun(text: string): number {
	let longest = 0;
	for (const run of text.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
	return longest;
}

function codeLanguage(node: DomNode): string {
	const code = collect(node, 'code')[0] ?? node;
	const className = code.attribs?.class ?? node.attribs?.class ?? '';
	const match = /(?:language|lang|highlight-source)-([\w+#.-]+)/.exec(className);
	return match?.[1] ?? code.attribs?.['data-lang'] ?? node.attribs?.['data-lang'] ?? '';
}

function renderChildren(node: DomNode, baseUrl: string): string {
	return (node.children ?? []).map((child) => renderNode(child, baseUrl)).join('');
}

function renderList(node: DomNode, baseUrl: string, ordered: boolean): string {
	const items = (node.children ?? []).filter(
		(child) => child.type === 'tag' && child.name === 'li',
	);
	const lines: string[] = [];
	let index = 1;
	for (const item of items) {
		const marker = ordered ? `${index++}. ` : '- ';
		const body = renderChildren(item, baseUrl).trim();
		if (!body) continue;
		const [first = '', ...rest] = body.split('\n');
		lines.push(`${marker}${first}`);
		for (const line of rest) lines.push(`${' '.repeat(marker.length)}${line}`);
	}
	return lines.length ? `\n\n${lines.join('\n')}\n\n` : '';
}

function renderTable(node: DomNode, baseUrl: string): string {
	const rows = collect(node, 'tr');
	if (rows.length === 0) return renderChildren(node, baseUrl);
	const cells = rows.map((row) =>
		(row.children ?? [])
			.filter((child) => child.type === 'tag' && (child.name === 'td' || child.name === 'th'))
			.map((cell) => renderChildren(cell, baseUrl).replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim()),
	);
	const width = Math.max(0, ...cells.map((row) => row.length));
	// A layout table with no cells is not a table: render its content instead.
	if (width === 0) return renderChildren(node, baseUrl);
	const line = (row: string[]) =>
		`| ${Array.from({length: width}, (_, index) => row[index] ?? '').join(' | ')} |`;
	const [header, ...body] = cells;
	return `\n\n${[line(header), `| ${Array.from({length: width}, () => '---').join(' | ')} |`, ...body.map(line)].join('\n')}\n\n`;
}

function renderNode(node: DomNode, baseUrl: string): string {
	if (node.type === 'text') return (node.data ?? '').replace(/\s+/g, ' ');
	if (node.type !== 'tag') return '';
	const name = (node.name ?? '').toLowerCase();
	const children = () => renderChildren(node, baseUrl);

	if (HEADINGS[name]) return `\n\n${'#'.repeat(HEADINGS[name])} ${children().trim()}\n\n`;

	switch (name) {
		case 'p':
			return `\n\n${children().trim()}\n\n`;
		case 'br':
			return '\n';
		case 'hr':
			return '\n\n---\n\n';
		case 'strong':
		case 'b': {
			const text = children().trim();
			return text ? `**${text}**` : '';
		}
		case 'em':
		case 'i': {
			const text = children().trim();
			return text ? `*${text}*` : '';
		}
		case 'del':
		case 's': {
			const text = children().trim();
			return text ? `~~${text}~~` : '';
		}
		case 'code': {
			const text = textOf(node).replace(/\s+/g, ' ');
			if (!text) return '';
			const fence = '`'.repeat(longestBacktickRun(text) + 1);
			const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
			return `${fence}${pad}${text}${pad}${fence}`;
		}
		case 'pre': {
			const code = textOf(node).replace(/^\n+|\n+$/g, '');
			if (!code.trim()) return '';
			const fence = '`'.repeat(Math.max(3, longestBacktickRun(code) + 1));
			return `\n\n${fence}${codeLanguage(node)}\n${code}\n${fence}\n\n`;
		}
		case 'a': {
			const text = children().trim();
			const href = node.attribs?.href;
			if (!href || isSamePageFragment(href, baseUrl)) return text;
			const url = resolveUrl(href, baseUrl);
			if (!url) return text;
			return text ? `[${text}](${url})` : `<${url}>`;
		}
		case 'img': {
			const src = node.attribs?.src;
			const url = src ? resolveUrl(src, baseUrl) : undefined;
			if (!url) return '';
			return `![${(node.attribs?.alt ?? '').replace(/\s+/g, ' ').trim()}](${url})`;
		}
		case 'ul':
			return renderList(node, baseUrl, false);
		case 'ol':
			return renderList(node, baseUrl, true);
		case 'blockquote': {
			const body = children().trim();
			if (!body) return '';
			return `\n\n${body
				.split('\n')
				.map((line) => `> ${line}`.trimEnd())
				.join('\n')}\n\n`;
		}
		case 'table':
			return renderTable(node, baseUrl);
		case 'dt':
			return `\n\n**${children().trim()}**\n`;
		case 'dd':
			return `\n${children().trim()}\n`;
		default:
			return children();
	}
}

/**
 * Collapse the whitespace the renderer leaves behind, without touching fenced
 * code: outside a fence, runs of spaces become one and blank runs become one
 * blank line.
 */
function normalize(markdown: string): string {
	const lines: string[] = [];
	let inFence = false;
	let blanks = 0;
	for (const raw of markdown.split('\n')) {
		if (/^\s*(```|~~~)/.test(raw)) {
			inFence = !inFence;
			lines.push(raw.trimEnd());
			blanks = 0;
			continue;
		}
		if (inFence) {
			lines.push(raw);
			continue;
		}
		const line = raw.replace(/[ \t]+/g, ' ').trimEnd();
		if (line === '') {
			blanks++;
			if (blanks > 1) continue;
		} else {
			blanks = 0;
		}
		lines.push(line);
	}
	return lines.join('\n').trim();
}

/** Pick the element that holds the article: the densest main-content
 * candidate when it carries a real amount of text — or most of the page's text,
 * which keeps a short article with its own header — else the whole body. */
function pickMain($: import('cheerio').CheerioAPI): {node: DomNode; body: boolean} {
	const body = $('body')[0] as DomNode | undefined;
	const bodyLength = body ? textOf(body).trim().length : 0;
	let best: {node: DomNode; length: number} | undefined;
	for (const selector of MAIN_SELECTORS) {
		for (const element of $(selector).toArray()) {
			const node = element as DomNode;
			const length = textOf(node).trim().length;
			if (!best || length > best.length) best = {node, length};
		}
	}
	if (best && (best.length >= 200 || best.length >= bodyLength * 0.5)) {
		return {node: best.node, body: false};
	}
	return {node: body ?? ($.root()[0] as DomNode), body: true};
}

/**
 * Drop link farms: a long list of short items is navigation (a language
 * selector, a tag cloud, a footer sitemap), not content. A real list of
 * results or a table of contents has longer entries or fewer of them.
 */
function dropLinkFarms($: import('cheerio').CheerioAPI): void {
	for (const list of $('ul, ol').toArray()) {
		const items = $(list).children('li').toArray();
		if (items.length < 20) continue;
		const total = items.reduce((sum, item) => sum + $(item).text().trim().length, 0);
		if (total / items.length < 40) $(list).remove();
	}
}

/** Render an HTML page as Markdown: title plus the main content. */
export async function htmlToMarkdown(
	html: string,
	baseUrl: string,
): Promise<{title: string; text: string}> {
	const {load} = await import('cheerio');
	const $ = load(html);
	const title = $('title').first().text().replace(/\s+/g, ' ').trim();
	$(NOISE).remove();
	dropLinkFarms($);
	const main = pickMain($);
	if (main.body) $(PAGE_CHROME).remove();
	const text = normalize(renderChildren(main.node, baseUrl));
	return {title: title || text.match(/^# (.+)$/m)?.[1]?.trim() || '', text};
}
