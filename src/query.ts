/**
 * Query shaping for engines that do not take free text.
 *
 * dev.to searches by tag, and its API takes several tags as repeated
 * parameters (`?tag=linear&tag=rust`, AND logic); a tag with a space 404s.
 * A free-text query is therefore reduced to 1–3 key terms.
 */

/** Words that carry no tag meaning; dropped before the tag list is cut. */
const STOP_WORDS = new Set([
	'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'how', 'in',
	'is', 'it', 'of', 'on', 'or', 'that', 'the', 'this', 'to', 'vs', 'was',
	'what', 'when', 'where', 'which', 'who', 'why', 'with',
]);

/** How many tags one query may carry. */
export const MAX_TAGS = 3;

/**
 * Reduce a query to tags: one word stays one tag, two or three words are all
 * kept, and a longer query keeps its three longest meaningful words in their
 * original order. A query made only of stop words keeps its words.
 */
export function tagQuery(query: string, max = MAX_TAGS): string[] {
	const words = query
		.toLowerCase()
		.split(/[^\p{L}\p{N}]+/u)
		.filter(Boolean);
	if (words.length === 0) return [];
	const meaningful = words.filter((word) => !STOP_WORDS.has(word));
	const base = meaningful.length > 0 ? meaningful : words;
	if (base.length <= max) return base;
	return base
		.map((word, index) => ({word, index}))
		.sort((a, b) => b.word.length - a.word.length || a.index - b.index)
		.slice(0, max)
		.sort((a, b) => a.index - b.index)
		.map(({word}) => word);
}

/** The `tag=` parameters for a query, e.g. `tag=linear&tag=rust`. */
export function tagQueryString(query: string, max = MAX_TAGS): string {
	return tagQuery(query, max)
		.map((tag) => `tag=${encodeURIComponent(tag)}`)
		.join('&');
}

/**
 * A strictly shorter prefix of the query: at most `maxWords` words, and
 * always fewer than the query itself. `undefined` when no shorter prefix
 * exists, so a timeout fallback cannot repeat the same request.
 */
export function firstWords(query: string, maxWords: number): string | undefined {
	const words = query.trim().split(/\s+/).filter(Boolean);
	const take = Math.min(maxWords, words.length - 1);
	if (take < 1) return undefined;
	return words.slice(0, take).join(' ');
}
