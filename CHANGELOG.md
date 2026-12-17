# Changelog

All notable changes to this package. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- `web_search` filters: `since`/`until` (a date range), `page` (pagination) and
  `sort: "relevance" | "date"`. A recipe declares how its API takes them
  (`dateFilter`, `paging`, `sort`); an engine that does not support a requested
  filter is named in `details.filtersIgnored`, and a chain where none supports
  it is an error instead of an answer that looks filtered.
- Recipe placeholders `{limit}`, `{page}`, `{since}`, `{until}`. `{limit}` fixes
  a real bug: 13 recipes hardcoded the page size, so `limit: 20` returned 10.
- `web_fetch` names a Cloudflare-style `403` for what it is and suggests the
  site's API or a mirror, instead of a bare `HTTP 403 from <url>`.
- `web_fetch` bot-protection fallback map extended: `blog.csdn.net`,
  `zhihu.com`, `juejin.cn`, `aerith.net`, `ysinc.co.jp`, `habr.com`, `vc.ru`
  and `practicum.yandex.ru` are now named as blocked hosts, with the measured
  barrier (anti-bot, expired certificate, connection reset) and any known
  alternative listed in the error.
- `devto` is enabled by default: removed `"disabled": true` from
  `recipes/core/devto.json`. The `news` category now runs `hn` + `devto`.
- `duckduckgo` added to the `web` category (enabled by default): a general
  keyless HTML engine, so `web` returns results for programming and
  documentation queries even when Mwmbl's per-IP quota is spent.
- `web_search` `lang` parameter: keeps only the engines whose recipe declares
  the language (`languages`), so the 32 multilingual recipes are reachable by
  code instead of by engine name. An engine that does not declare the language
  is not asked at all — it cannot spend a request or a quota; a category where
  none declares it is an error that lists the languages it does declare.

### Fixed

- A recipe missing `name`, `category`, `kind`, `url`, `fields`, `results` or
  `item` is refused at load, naming the file's own problem. Before, it loaded
  silently and failed later: a missing `name` could crash the chain sort with
  `undefined.localeCompare`, and a missing `url` crashed the template fill.
- URL dedup kept the host but dropped the port, so `example.com:8080/page` and
  `example.com/page` collapsed into one result. The port is part of the key now.
- `europepmc` declares `languages: ["en"]`, so it matches `lang: "en"` like the
  other English-only engines.

### Changed

- Date-filter values that share a URL parameter are comma-joined: Crossref and
  HN answer `400` to a repeated `filter=` / `numericFilters=` (measured).
- Open Library declares no date filter: its `first_publish_year` is an exact
  year, not a range, and `last_publish_year` is ignored.

### Notes

- Cloudflare-protected sites are accepted as out of reach: TLS impersonation
  (libcurl-impersonate, Chrome 146) gets `403` from `www.npmjs.com`,
  stackoverflow, reddit, zhihu, medium and g2 as well, so the 3.8 MB native
  dependency would buy one site (measured 2026-12-16).
- No proxy/egress support, and none planned: Tor would break the per-IP quotas
  the engines rely on.

## [0.1.0] — 2026-12-16

First public release.

### Added

- `web_search`: keyless search over recipe-described engines, six categories
  (`web`, `academic`, `code`, `reference`, `news`, `media`), `all` and `first`
  modes, round-robin merge with URL dedup, per-engine failures.
- `web_fetch`: page fetch with an SSRF guard checked at connect time, HTML to
  Markdown with main-content extraction, PDF text extraction, charset
  detection, binary-type refusal.
- 21 built-in recipes; 10 enabled by default. `web` runs Mwmbl and Wiby.
- Session caches for search answers and fetched pages (TTL 5 minutes, 100
  entries).
- Per-engine pacing (`minIntervalMs`), persisted quotas (`quota`), and a
  persisted `Retry-After` park that survives a restart.
- Recipe features: `urlTemplate`, `required` fields with a `skipped` count,
  `queryStyle: "tags"`, `onTimeout` fallback, HTML recipes with
  `ready`/`empty`/`blocked` selectors.
- `/websearch doctor [--probe]` and `/websearch state clear`.
- A `pi-keyless-search.json` in the project folder overrides the global config key
  by key (trusted projects only).
- Offline test suite (fixture server, no network), nightly live smoke check,
  and `probe`/`smoke` scripts.

### Notes

- A failed tool call is an error result (`isError: true`, `details.ok: false`),
  not a successful answer that starts with the tool name.
- An engine that answers with nothing is not a failure: the tool returns
  `No results.` and `failures` stays empty.
