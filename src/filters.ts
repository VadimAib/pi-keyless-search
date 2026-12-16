/**
 * Search filters: a date range, a page, a sort order.
 *
 * The runner knows no engine by name. A recipe declares how its API takes a
 * filter (`dateFilter`, `paging`, `sort`), and this module turns the call's
 * `since`/`until`/`page`/`sort` into the templates that recipe declared. An
 * engine that declares nothing is not silently filtered: it is reported in
 * `filtersIgnored`, and a call whose filters no engine in the chain supports
 * is an error rather than an answer that looks filtered but is not.
 */

import type {DateFilter, Engine} from './types.js';

/** A date range as the caller gave it, normalised to `YYYY-MM-DD`. */
export type DateRange = {since?: string; until?: string};

/** What a call asks for, beyond the query text. */
export type Filters = DateRange & {
	/** 1-based page number; 1 is the first page. */
	page?: number;
	sort?: 'relevance' | 'date';
};

/** The values a recipe template is filled with for one request. */
export type FilterValues = {
	limit: number;
	page: number;
};

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Normalise a date to `YYYY-MM-DD`, or `undefined` when it is not a real
 * calendar day. A full ISO timestamp is accepted and cut to its day.
 */
export function normalizeDate(value: unknown): string | undefined {
	if (typeof value !== 'string') return undefined;
	const match = DATE.exec(value.trim().slice(0, 10));
	if (!match) return undefined;
	const [, year, month, day] = match;
	const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
	// Reject 2026-02-31: the Date constructor rolls it over to March.
	if (date.getUTCMonth() !== Number(month) - 1 || date.getUTCDate() !== Number(day)) {
		return undefined;
	}
	return `${year}-${month}-${day}`;
}

/** The day as unix seconds, for APIs that filter by timestamp. */
export function unixSeconds(date: string): number {
	return Math.floor(Date.parse(`${date}T00:00:00Z`) / 1000);
}

/**
 * Read the filters of a call. An unparsable date or a page below 1 is an
 * error: silently dropping it would answer a different question than the one
 * asked.
 */
export function readFilters(params: {
	since?: unknown;
	until?: unknown;
	page?: unknown;
	sort?: unknown;
}): Filters {
	const since = params.since === undefined ? undefined : normalizeDate(params.since);
	if (params.since !== undefined && !since) {
		throw new Error(`since must be a date (YYYY-MM-DD), got ${JSON.stringify(params.since)}`);
	}
	const until = params.until === undefined ? undefined : normalizeDate(params.until);
	if (params.until !== undefined && !until) {
		throw new Error(`until must be a date (YYYY-MM-DD), got ${JSON.stringify(params.until)}`);
	}
	if (since && until && since > until) {
		throw new Error(`since (${since}) is after until (${until})`);
	}
	let page: number | undefined;
	if (params.page !== undefined) {
		const value = Number(params.page);
		if (!Number.isInteger(value) || value < 1) {
			throw new Error(`page must be a whole number of 1 or more, got ${JSON.stringify(params.page)}`);
		}
		page = value;
	}
	const sort =
		params.sort === undefined
			? undefined
			: params.sort === 'relevance' || params.sort === 'date'
				? params.sort
				: undefined;
	if (params.sort !== undefined && !sort) {
		throw new Error(`sort must be "relevance" or "date", got ${JSON.stringify(params.sort)}`);
	}
	return {since, until, page, sort};
}

/** True when the call asks for something an engine may not support. */
export function hasFilters(filters: Filters): boolean {
	return filters.since !== undefined || filters.until !== undefined || filters.sort !== undefined;
}

/** Fill `{value}` and `{unix}` in a date-filter template. */
function fillDate(template: string, date: string): string {
	return template.replaceAll('{value}', date).replaceAll('{unix}', String(unixSeconds(date)));
}

/**
 * The URL fragments a recipe declares for this call: the date range and the
 * sort order. Date values that share a parameter are comma-joined, because
 * Crossref and HN reject a repeated parameter with 400. A fragment that is
 * already part of the URL is not repeated, so a recipe may carry a default
 * (`sort=relevance`) that a call overrides.
 */
export function urlFragments(engine: Engine, filters: Filters): string[] {
	const groups = new Map<string, string[]>();
	const add = (filter: DateFilter | undefined, date: string | undefined) => {
		if (!filter?.param || !filter.value || !date) return;
		const values = groups.get(filter.param) ?? [];
		values.push(fillDate(filter.value, date));
		groups.set(filter.param, values);
	};
	add(engine.dateFilter?.since, filters.since);
	add(engine.dateFilter?.until, filters.until);
	const fragments = [...groups].map(([param, values]) => `${param}=${values.join(',')}`);
	if (filters.sort === 'date' && engine.sort?.date && !engine.url.includes(engine.sort.date)) {
		fragments.push(engine.sort.date);
	}
	return fragments;
}

/**
 * The search text with the recipe's query-side date filters appended. GitHub
 * and Zenodo take the range inside `q=`, so the recipe declares it as a
 * suffix rather than a URL parameter.
 */
export function filteredQuery(engine: Engine, query: string, filters: Filters): string {
	let text = query;
	if (filters.since && engine.dateFilter?.since?.query) {
		text += fillDate(engine.dateFilter.since.query, filters.since);
	}
	if (filters.until && engine.dateFilter?.until?.query) {
		text += fillDate(engine.dateFilter.until.query, filters.until);
	}
	return text;
}

/** The page number this engine's API expects for the requested page. */
export function pageValue(engine: Engine, filters: Filters, limit: number): number {
	const page = filters.page ?? 1;
	const start = engine.paging?.pageStart ?? 1;
	if (engine.paging?.pageOffset) return (page - 1) * limit;
	return page - 1 + start;
}

/**
 * The filters this engine cannot honour: a date range or a sort order it does
 * not declare. A page is not listed — an engine without `paging` simply
 * answers page 1, and the caller sees the same results.
 */
export function unsupported(engine: Engine, filters: Filters): string[] {
	const missing: string[] = [];
	if (filters.since && !engine.dateFilter?.since) missing.push('since');
	if (filters.until && !engine.dateFilter?.until) missing.push('until');
	if (filters.sort === 'date' && !engine.sort?.date && !engine.sort?.dateUrl) missing.push('sort');
	return missing;
}

/** The template values for one request to one engine. */
export function filterValues(
	engine: Engine,
	filters: Filters,
	limit: number,
): FilterValues {
	return {limit, page: pageValue(engine, filters, limit)};
}

/** A `DateFilter` as a recipe declares it, for validation. */
export function isDateFilter(value: unknown): value is DateFilter {
	if (value === null || typeof value !== 'object') return false;
	const filter = value as DateFilter;
	const url = (filter.param === undefined || typeof filter.param === 'string') &&
		(filter.value === undefined || typeof filter.value === 'string');
	const query = filter.query === undefined || typeof filter.query === 'string';
	return url && query;
}

/** True when the filter is a URL parameter (as opposed to a query suffix). */
export function isUrlFilter(filter: DateFilter): boolean {
	return typeof filter.param === 'string' && typeof filter.value === 'string';
}
