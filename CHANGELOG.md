# Changelog

All notable changes to this package. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- `arxiv` engine and the `kind: "xml"` recipe kind. `results` is a slash path to
  the repeated element (`entry`), a field path reads an element's text, and a
  trailing `@name` reads an attribute (`link/@href`). The arXiv recipe uses the
  Atom API with a phrase query (`all:"…"`) and 3 s pacing, and ships enabled in
  `academic`.
- 11 language recipes: `duckduckgo-zh/-ja/-pt/-hi/-ko/-it` (the `kl` parameter)
  and `wikipedia-en/-pt/-hi/-ko/-it`. All probed live on 2026-12-17.
- `web_fetch` `urls`: up to three pages in one call, each returned as its own
  section. A failure on one page does not hide the others, and every URL goes
  through the same SSRF guard and cache (`details.pages`).
- `fields.published`: a recipe can name the publication date; `web_search`
  shows it next to the title (`2026-08-20T08:48:51Z` → `2026-08-20`).
- `details.unwrapped`: result URLs decoded out of an engine's own redirector.
- `details.probableJsRendered`: a large HTML page with almost no prose is named
  as a JavaScript shell, and the text carries a hint instead of a silent stub.
- Recipe fields `paceGroup` (the pacing and cooldown key; default the host of
  the URL) and `blockedBackoffMs` (how long a blocked answer without a retry
  delay parks the engine; default 30 000, `0` disables).

### Changed

- The default category chain keeps only engines that declare `en` (or declare
  no language). `web` is `duckduckgo`, `mwmbl`, `wiby`; `reference` is
  `wikipedia-en`, `openlibrary`; `academic` is `arxiv`, `crossref`,
  `cyberleninka`. Language-specific engines are reached through `lang` or an
  explicit `engines` list. Before, every `web` search sent five requests to
  `html.duckduckgo.com` within about a second, and German or Japanese results
  appeared in an English query.
- Pacing and cooldown are keyed by host, so a park on `duckduckgo` protects
  `duckduckgo-ru` instead of letting the sibling variant re-hit the same limit.
- The blocked-host map matches parent domains (`zhuanlan.zhihu.com` inherits
  `zhihu.com`) and carries a reason, which the refusal message now uses.

### Fixed

- DuckDuckGo result links are decoded from `duckduckgo.com/l/?uddg=…` into the
  real URL. The redirector answers `400` to a plain HTTP client, so the URL was
  not citable before; `details.unwrapped` counts the decoded ones.
- A blocked answer without `Retry-After` (a `202` challenge, a bare `403`)
  parks the engine for `blockedBackoffMs` instead of re-hitting the same limit
  on the next call.
- A spent quota is reported before a short park: after a `429` the error says
  `quota exhausted, resets in …` rather than `rate limited … in 30 s`, and a
  call that will not go out does not spend a quota unit.
- `languageHint` describes the chain that actually ran, not every enabled
  engine, so it no longer claims Russian support from an engine the default
  chain left out.

### Notes

- `wikipedia-en` answered `200` on 2026-12-17 after a `429` on 2026-12-13. It is
  treated as flaky: a `429` parks it for 30 s and `openlibrary` still answers.
- The 20 recipes that are still `disabled` were re-probed on 2026-12-17 and all
  fail (404, missing ready selector, 403, connection reset). They stay off
  until their selectors are rewritten.

## [0.3.0] — 2026-12-17

### Added

- `web_search` `lang` parameter: keeps only the engines whose recipe declares
  the language (`languages`), so the multilingual recipes are reachable by code
  instead of by engine name. An engine that does not declare the language is
  not asked at all — it cannot spend a request or a quota; a category where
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

- Development material (tests, scripts, measurement logs, CI workflows, ADRs)
  moved to `.dev/`, which is gitignored and not published. The public tree is
  `src/`, `recipes/core/` and the root files. Accepted cost: GitHub Actions
  reads only `.github/workflows/` at the root, so the CI and nightly smoke
  workflows no longer run.

## [0.2.1] — 2026-12-17

### Added

- 32 multilingual and language-specific search recipes: German, French,
  Spanish, Russian, Chinese and Japanese web and reference engines, each with
  its `languages` list.

## [0.2.0] — 2026-12-16

### Added

- `languages` on recipes: the ISO 639-1 codes an engine's index covers.
- A language hint on an empty answer: a query in a script no engine in the
  chain declares (CJK, Cyrillic) says so and suggests a way forward.
- `hatena` recipe (Japanese, opt-in).
- More blocked hosts named by `web_fetch`: `habr.com`, `vc.ru`,
  `practicum.yandex.ru`.

## [0.1.2] — 2026-12-16

Version bump only; no code change.

## [0.1.1] — 2026-12-16

### Added

- `web_fetch` extracts embedded page data (`__NEXT_DATA__`, JSON-LD, Open Graph
  meta) when a JS-rendered page has no `<title>` of its own.
- `web_fetch` tries a site's own API or a public mirror before giving up on a
  bot-protection answer (npm → `registry.npmjs.org`, Stack Overflow →
  `api.stackexchange.com`, Medium → its RSS).
- The bot-protection map names more blocked hosts with the measured barrier:
  `blog.csdn.net`, `zhihu.com`, `juejin.cn`, `aerith.net`, `ysinc.co.jp`.
- `duckduckgo` added to the `web` category: a general keyless HTML engine, so
  `web` answers programming and documentation queries even when Mwmbl's per-IP
  quota is spent.
- `devto` enabled by default; the `news` category runs `hn` + `devto`.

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
- `web_search` filters: `since`/`until` (a date range), `page` (pagination) and
  `sort: "relevance" | "date"`. A recipe declares how its API takes them
  (`dateFilter`, `paging`, `sort`); an engine that does not support a requested
  filter is named in `details.filtersIgnored`, and a chain where none supports
  it is an error instead of an answer that looks filtered.
- Recipe placeholders `{limit}`, `{page}`, `{since}`, `{until}`. `{limit}` fixes
  a real bug: 13 recipes hardcoded the page size, so `limit: 20` returned 10.
- `web_fetch`: page fetch with an SSRF guard checked at connect time, HTML to
  Markdown with main-content extraction, PDF text extraction, charset
  detection, binary-type refusal.
- `web_fetch` names a Cloudflare-style `403` for what it is and suggests the
  site's API or a mirror, instead of a bare `HTTP 403 from <url>`.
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

### Changed

- Date-filter values that share a URL parameter are comma-joined: Crossref and
  HN answer `400` to a repeated `filter=` / `numericFilters=` (measured).
- Open Library declares no date filter: its `first_publish_year` is an exact
  year, not a range, and `last_publish_year` is ignored.

### Notes

- A failed tool call is an error result (`isError: true`, `details.ok: false`),
  not a successful answer that starts with the tool name.
- An engine that answers with nothing is not a failure: the tool returns
  `No results.` and `failures` stays empty.
