# pi-keyless-search

Web search and page fetch for [pi](https://pi.dev), as a pi extension. No MCP, no
API keys. Two tools:

- **`web_search`** — query one or more keyless engines and get merged,
  source-named results.
- **`web_fetch`** — fetch a page and get its readable text, with an SSRF guard.

Engines are plain recipes (a URL template, HTTP method, and field paths), so any
keyless JSON or HTML API can be added without code. SearXNG is intentionally not
the foundation: public instances measured as unusable defaults (HTML instead of
JSON, or 429), so the built-in engines stand on their own.

## Install

`pi-keyless-search` is a [pi package](https://pi.dev). Install it into pi:

```bash
pi install npm:pi-keyless-search
```

pi loads `src/index.ts` as the extension and registers both tools. No config is
required for the first search.

## Usage

The model calls the tools directly. Each returns numbered results with the
producing engine named, e.g.

```
1. Some paper title [crossref]
   https://doi.org/10.xxxx/...
   Abstract snippet…
```

### `web_search`

| Param | Meaning |
|---|---|
| `query` | The search text. |
| `category` | `web` (default), `academic`, `code`, `reference`, `news`, `media`. Picks the enabled engines of that intent. |
| `engines` | Explicit engine names, in order; overrides `category`. |
| `limit` | Maximum results (default 10). Reaches the engine as its page size, capped by the recipe's own `limit`. |
| `mode` | `all` (default for a category) queries every enabled engine and merges; `first` (default for an explicit list) stops at the first answer. |
| `since` | Only results published on or after this day (`YYYY-MM-DD`). |
| `until` | Only results published before this day (`YYYY-MM-DD`). |
| `page` | Page number, 1-based (default 1). |
| `sort` | `relevance` (default) or `date` (newest first, where the engine supports it). |

**Filters.** A date range, a page and a sort order are passed only to the
engines whose recipe declares how to take them; the rest are named in
`details.filtersIgnored` (and the text ends with `(filter not applied by: …)`),
so an answer that looks filtered never silently is not. When *no* engine in the
chain supports the requested filter the call is an error — drop the filter or
name an engine that supports it. `page` is not listed there: an engine without
paging simply answers page 1.

Which engines take what (measured 2026-12-16, see `docs/engines.md`):

| Filter | Engines |
|---|---|
| date range | crossref, hn, github, stackexchange, zenodo, archive, europepmc (slow) |
| page | crossref, hn, github, openlibrary, stackexchange, npm, openverse, zenodo, doaj, devto, gitlab, nuget, packagist, rubygems, dockerhub, archive, cyberleninka |
| `sort: "date"` | crossref, github, hn, openlibrary, stackexchange, zenodo, doaj, gitlab, huggingface, europepmc |

`site:` is deliberately not a parameter: a real domain filter exists only on
GitHub (`user:`/`org:`), Openverse (`source=`) and HN (which then searches the
URL field *instead of* the text), so one parameter would mean three different
things. Engine query syntax passes through instead —
`web_search(query: "linear user:facebook", engines: ["github"])` works because
the query goes into `q=` as given.

**Merging.** In `all` mode, up to three engines run at once. Their answers are
interleaved by rank (first result of each engine, then second, …) and
duplicates are dropped by normalised URL before the limit is applied. Every
result names its engine; every engine that did not contribute is listed under
`failures` with a reason. Ranking across engines stays round-robin on purpose:
the scores are not comparable (Crossref has none, HN has `points`, GitHub
`score`, npm `score.final`), so a normalised score would be invented, not
measured.

**Empty is not broken.** An engine that answers with nothing is not a failure:
the answer was empty, not the request. When every engine answers empty the tool
returns `No results.` with `failures` empty. Only engines that errored, timed
out or were blocked appear under `failures`; the call is an error only when
every engine failed.

**Cache.** A repeated identical query within the session is answered from an
in-memory cache (TTL 5 minutes, 100 entries) without touching the network, so
iterating on a question does not re-spend per-IP quotas (Mwmbl 1000/month,
GitHub 10/minute). A cache hit returns the stored answer with `cached: true`.

**Pacing.** A recipe can set `minIntervalMs` to space requests to that engine;
the pacer is session-wide and shared by concurrent searches. GitHub is paced at
6 s (10/minute), Crossref, Mwmbl and Wiby at 1 s. A blocked answer that carries
`Retry-After` or `X-RateLimit-Reset` parks the engine for that long, and a wait
longer than 10 s fails fast with a `rate limited` failure instead of hanging the
call. Pacing regulates frequency, not a monthly quota: Mwmbl's 1000/month still
relies on the cache.

### `web_fetch`

| Param | Meaning |
|---|---|
| `url` | The page to fetch. |
| `maxChars` | Cap on the returned text in characters (default 30 000, range 1 000–200 000). |

Returns the page title and its readable text. HTML is parsed and rendered as
**Markdown**: the main content is picked (an `<article>`, `<main>`, or the
densest content container) and navigation, headers, footers and sidebars are
dropped, so the model reads the article instead of the chrome around it. Links
keep their absolute URL, code keeps its indentation inside a fenced block with
its language, and lists, tables and quotes keep their shape. Plain text /
Markdown / JSON / XML are returned as-is, and PDFs are text-extracted (via
`unpdf`, a pdfjs-based extractor: encrypted files with an empty user password
work, and subset fonts without a ToUnicode CMap come out correct; a scanned PDF
with no text layer returns a clear error instead of noise). At most
`pdfMaxPages` pages (default 20, capped at 20) are read. Other binary types are
refused with the type named. The charset is read from the `Content-Type` header
or the document's `<meta>` tag, so non-UTF-8 pages (e.g. Windows-1251 Russian,
GBK Chinese) decode correctly. Responses are capped at 5 MB, and the returned
text at `maxChars` (default 30 000): a cut text ends with `[truncated]` and
`details.truncated` is `true`, so the model can tell a short page from a cut
one. A repeated fetch of the same URL and cap is answered from the session page
cache (TTL 5 minutes, 100 entries, `details.cached: true` on a hit) instead of
re-hitting the network; a stale page is refetched.

Private hosts (loopback, `10/8`, `192.168/16`, link-local, `.local`) are refused.
The check runs inside the DNS lookup, so the address that is validated is the
address the socket connects to: a redirect, or a name that changes its answer
between check and connect (DNS rebinding), cannot reach a private address. The
original URL and every redirect hop are also checked by name.

### Sites that block non-browser clients

Some sites answer `403` to any plain HTTP client, whatever the headers: npmjs.com,
stackoverflow.com, reddit.com, zhihu.com, medium.com, g2.com. This is a
Cloudflare bot-management decision, and it is **not** fixed by imitating a
browser's TLS fingerprint: measured 2026-12-16, `webveil` (libcurl-impersonate,
Chrome 146 fingerprint) got `403` from `www.npmjs.com`, stackoverflow, reddit,
zhihu, medium and g2 as well — only the apex `npmjs.com` URL answered `200`.
The fix would be a 3.8 MB native dependency per platform for one site, so this
package accepts the refusal and says so:

```
web_fetch: www.npmjs.com refused the request (HTTP 403): the site blocks
non-browser clients. Try the site's own API or a mirror (e.g.
registry.npmjs.org for npm, api.stackexchange.com for Stack Overflow), or
another source
```

The content is usually reachable another way (all measured `200`):

| Site | Working alternative |
|---|---|
| npmjs.com | `registry.npmjs.org/<pkg>` (JSON, includes the readme) |
| stackoverflow.com | `api.stackexchange.com/2.3/questions/<id>?site=stackoverflow&filter=withbody` |
| medium.com | `medium.com/feed/@<user>` (RSS) |
| reddit.com | none found: `.json` and `old.reddit.com` are `403` too |
| csdn.net | none found: articles sit behind anti-bot protection, no keyless API |
| zhihu.com | none found: answers require JavaScript or authentication |
| juejin.cn | none found: articles require JavaScript and custom headers |
| aerith.net | none: expired TLS certificate, connection is refused |
| ysinc.co.jp | none: connection reset (ECONNRESET) |

## Built-in engines

55 recipes ship in `recipes/core/`. 25 are enabled by default; the other
30 are present but off until you name them (or clear `disabled`).

| Category | Enabled by default |
|---|---|
| `academic` | crossref, cyberleninka |
| `code` | github, npm, stackexchange |
| `reference` | openlibrary, wikipedia-de, wikipedia-es, wikipedia-fr, wikipedia-ja, wikipedia-ru, wikipedia-zh |
| `news` | hn, devto |
| `media` | openverse |
| `web` | duckduckgo, duckduckgo-de, duckduckgo-es, duckduckgo-fr, duckduckgo-ru, mwmbl, wiby |

Opt-in (add to `engines`, or remove from `disabled`): europepmc, zenodo, doaj,
internet archive (`archive`), gitlab, huggingface, nuget, packagist,
rubygems, dockerhub, plus the not-yet-live-verified 4pda-ru, 01net-com,
51cto, baidu-baike, barrapunto-com, cnblogs, coolshell, developpez-com,
golem-de, habr-com, heise-de, hudong, infoq-cn, meneame-net, oschina,
ruanyifeng, segmentfault, v2ex, zenn-dev.

`web` has seven engines: DuckDuckGo is the primary general web engine and
returns results for programming and documentation queries (for example
`typescript` → typescriptlang.org, Wikipedia, W3Schools); four DuckDuckGo
language variants (`duckduckgo-de/-es/-fr/-ru`, via the `kl` parameter) share
its markup; Mwmbl is a general index with a 1000 requests/month per-IP quota
that cannot be raised (its API takes no key); Wiby is the small,
hand-curated "classic web" fallback when the other two have nothing. All run
in `all` mode and are merged by rank, so a spent Mwmbl quota no longer kills
`web` search — the others still answer.

DuckDuckGo result links go through a `duckduckgo.com/l/?uddg=…` redirect that
a browser follows; a plain HTTP client (including `web_fetch`) may get `400` on
them, so rely on the inline title and snippet, or open the link in a browser.

### Documentation and process articles

`devto` (dev.to) is enabled by default in the `news` category, but it
searches **by tag, not full text**: `queryStyle: "tags"` reduces a query to
1–3 key terms and sends repeated `tag=` parameters (AND logic). A Russian
query such as "документируй только в конце сессии" will not match dev.to's English tags. For documentation/agile-process topics:

- Use English keywords with `category: "news"`: `web_search(query: "documentation agile", category: "news")` hits dev.to articles tagged `documentation`/`agile` and HN posts.
- Use `web_fetch` on a known documentation URL directly when `web_search` does not find it.
- For full-text search over dev.to, name `engines: ["devto"]` explicitly with 1–3 English tags, e.g. `web_search(query: "documentation process", engines: ["devto"])`.

Europe PMC is opt-in because it is slow on multi-word queries: it gets 15 s,
then one retry with a shorter query at 10 s (see `onTimeout` below). Name it
explicitly for a deep academic search; the default `academic` chain is Crossref
plus CyberLeninka.

Which endpoints actually work changes over time; the probe table with reasons
lives in [`docs/engines.md`](docs/engines.md).

#### Chinese and Japanese documentation searches

None of the built-in engines indexes Chinese- or Japanese-language technical
articles well: queries like `软件文档 实现后` or `敏捷开发 文档` return npm
packages or nothing at all, and sources that do cover them (CSDN for China,
aerith.net for Japan) are behind anti-bot protection or have expired
certificates, so `web_fetch` cannot reach them either.

Workaround that works in practice:

- Rephrase the query in English and use `category: "news"` or `category: "web"`:
  `web_search(query: "software documentation after implementation")`
- If you already know a URL, fetch it directly with `web_fetch` — but expect
  `403`/`521`/certificate errors on CSDN, Zhihu, Juejin, aerith.net and
  ysinc.co.jp; the tool names the barrier and the alternatives it tried.

Per-language Wikipedia (`wikipedia-ru/ja/zh/de/fr/es`) and DuckDuckGo
(`duckduckgo-ru/de/fr/es`) recipes ship enabled by default and cover those
languages via Wikipedia and DuckDuckGo itself. Dedicated Chinese/Japanese
sources (`baidu-baike`, `qiita-com`, `zenn-dev` and others) also ship as
recipes but are disabled pending live verification — name them with
`engines: [...]` after a successful `node scripts/probe.mjs --engines <name>`.
For the sites below (CSDN, Zhihu, Juejin, aerith.net, ysinc.co.jp) there are
no keyless APIs, so no engine can be added for them without a key or a
JavaScript renderer.

## Config

Options live in a JSON file (override the path with `PI_KEYLESS_SEARCH_CONFIG`):

| Platform | Path |
|---|---|
| Windows | `%APPDATA%\pi-keyless-search\config.json` (falls back to `%LOCALAPPDATA%`, then the home directory) |
| Linux, macOS | `~/.config/pi-keyless-search/config.json` |

A `pi-keyless-search.json` in the folder pi runs in overrides the global file key by
key, so a project can pin its own engines or limits without touching the global
config.

```json
{
  "category": "web",
  "limit": 10,
  "timeoutMs": 15000,
  "recipes": ["./my-recipes"],
  "engines": null,
  "disabled": ["mwmbl"],
  "mode": "all",
  "cacheTtlMs": 300000,
  "cacheMax": 100,
  "pdfMaxPages": 20,
  "maxChars": 30000,
  "quotaFile": "./quota.json",
  "quota": {"mwmbl": {"limit": 1000, "window": "month"}},
  "quotaEnabled": true,
  "cooldownEnabled": true,
  "minIntervalMs": {"mwmbl": 2000}
}
```

Precedence, highest first:

1. A tool parameter (`engines`, `mode`, `limit`, …) overrides config.
2. An explicit `engines` list overrides `category`.
3. A recipe in `recipes` with the same `name` replaces a built-in one.
4. `disabled` removes built-in engines from the default chain; naming an engine
   in `engines` re-includes it.

## Adding your own engine

Drop a JSON recipe in a directory named by `config.recipes`, or in
`recipes/core/` for a fork. Minimal shape:

```json
{
  "name": "myapi",
  "category": "web",
  "kind": "json",
  "url": "https://api.example.com/search?q={query}&n={limit}&page={page}",
  "results": "items",
  "fields": {
    "title": { "path": "title" },
    "url": { "path": "link" },
    "snippet": { "path": "excerpt" }
  },
  "limit": 100,
  "timeoutMs": 15000,
  "order": 50,
  "minIntervalMs": 1000,
  "paging": {},
  "dateFilter": {
    "since": { "param": "from", "value": "{value}" },
    "until": { "param": "to", "value": "{value}" }
  },
  "sort": { "date": "sort=created&order=desc" }
}
```

`limit` and `timeoutMs` are optional: the defaults are 10 results and 15 s, so
a recipe only needs them when it differs from the default. `limit` is also the
cap on the page size the engine is asked for: a call with a larger `limit` is
cut to it, so set it to the API's own maximum (GitHub and StackExchange 100).

### Placeholders

| Placeholder | Filled with |
|---|---|
| `{query}` | the query, URL-encoded |
| `{tags}` | repeated `tag=` parameters (see `queryStyle`) |
| `{limit}` | the page size for this call (the call's `limit`, capped by the recipe's `limit`) |
| `{page}` | the page number, or the item offset with `paging.pageOffset` |

A placeholder nothing fills is refused at load, so a request cannot go out
with a literal `{page}` in it. A date range is not a placeholder: it is
declared as `dateFilter` (below), so there is one way to apply it.

### Paging

`"paging": {}` means the API takes a 1-based page number in `{page}`.
`"paging": {"pageStart": 0}` is for Algolia (HN), whose first page is 0.
`"paging": {"pageOffset": true}` sends the item offset `(page - 1) * limit`
instead, for APIs that take `offset`/`from`/`skip` (Crossref, npm, NuGet,
CyberLeninka). `{page}` works in `body` too, so a POST engine can page.

### Date range

A date filter is either a URL parameter or a suffix on the search text:

```json
"dateFilter": {
  "since": { "param": "filter", "value": "from-pub-date:{value}" },
  "until": { "param": "filter", "value": "until-pub-date:{value}" }
}
```

`{value}` is the date as given (`YYYY-MM-DD`), `{unix}` the same day as unix
seconds (HN, StackExchange). Values that share a `param` are **comma-joined**
into one parameter — Crossref and HN answer 400 to a repeated `filter=` /
`numericFilters=` — so the example above sends
`filter=from-pub-date:2024-01-01,until-pub-date:2024-12-31`.

Engines that take the range inside the query text use `query` instead:

```json
"dateFilter": {"since": {"query": " pushed:>{value}"}}
```

An engine with no `dateFilter` is reported in `details.filtersIgnored` when a
range is asked for. Open Library is the example: its `first_publish_year` is an
exact year, not a range, so it declares none rather than answer a narrower
question than the one asked.

### Sort

`"sort": {"date": "sort=published&order=desc"}` maps the closed vocabulary
`sort: "date"` onto the engine's own parameter. `relevance` is the default and
needs no entry. An engine without a `date` entry is reported in
`details.filtersIgnored` when `sort: "date"` is asked for.

When date sorting is a separate endpoint rather than a parameter (HN Algolia's
`search_by_date`), the recipe declares `"sort": {"dateUrl": "…?q={query}…"}`
instead: a full URL template used in place of `url` for `sort: "date"` calls.
`date` and `dateUrl` are mutually exclusive, and `dateUrl` must carry a
`{query}` or `{tags}` placeholder — an endpoint that carries no query would
answer a different question than the one asked.

`kind: "html"` instead of `"json"` uses CSS selectors: `item` names one result,
`fields` use `selector` (and optionally `attr`, e.g. `href`), and optional
`ready` / `empty` / `blocked` selectors mark rendered, no-results, and
challenge pages. See `src/types.ts` for the full field set.

`minIntervalMs` spaces requests to one engine (session-wide). Set it to the
engine's published rate: GitHub 10/minute is `6000`, Crossref 1/second is
`1000`. A `429`/`403` with `Retry-After` or `X-RateLimit-Reset` parks the engine
for that long automatically. A config `"minIntervalMs": {"mwmbl": 2000}`
overrides the recipe field by engine name.

### Tag-based engines (`queryStyle`)

An engine that searches by tag rather than free text sets `"queryStyle":
"tags"` and puts `{tags}` in the URL instead of `{query}`. The query is
reduced to 1–3 key terms — one word stays one tag, two or three words are all
kept, a longer query keeps its three longest meaningful words (stop words
dropped) — and rendered as repeated parameters: `?tag=linear&tag=rust`.

```json
{
  "name": "devto",
  "kind": "json",
  "url": "https://dev.to/api/articles?{tags}",
  "queryStyle": "tags",
  "results": ""
}
```

dev.to uses this: its API takes several tags with AND logic, and a tag with a
space 404s, so `linear b` becomes `tag=linear&tag=b`. It stays off by default.

### Timeout fallback (`onTimeout`)

`"onTimeout": {"words": 2, "timeoutMs": 10000}` retries a timed-out query
once with a shorter prefix — at most `words` words, and always fewer than the
original — under a fresh budget. A one-word query has no shorter prefix and is
not retried. Europe PMC uses it: a long query that times out at 15 s is retried
with a shorter query at 10 s, so a slow engine cannot hold a fan-out slot for
the whole call.

### Persisted quotas

A recipe can set `"quota": {"limit": 1000, "window": "month"}` (or
`"window": "day"`): one reservation is taken from a persisted counter before
each request, so a monthly spend survives restarts that the session pacer
cannot. The counter lives in `%LOCALAPPDATA%\pi-keyless-search\quota.json`
(Windows) or `~/.cache/pi-keyless-search/quota.json`; `PI_KEYLESS_SEARCH_STATE` or the
config `quotaFile` points it elsewhere. A `429` exhausts the engine's whole
window, so the next search fails fast with `quota exhausted` instead of
spending another request. Mwmbl ships with 1000/month; StackExchange with
300/day. Config overrides: `quota` (per-engine), `quotaFile`, `quotaEnabled`
defaults to `true`.

The same file records a cooldown: a blocked answer that carries `Retry-After`
or `X-RateLimit-Reset` parks the engine for that long, and the park survives a
restart — the next process fails fast with `rate limited` instead of re-hitting
the engine. Expired parks are pruned on the next write. `quotaEnabled: false`
turns the counter off; the persisted park is controlled separately by
`cooldownEnabled` (default `true`), so a park still survives a restart when
quotas are off. Set both to `false` to leave the state file untouched.

### URL from item fields (`urlTemplate`)

When the URL can't be taken directly from a field, use `urlTemplate` with
placeholders like `{doi}` or `{id}`. The URL is rendered from the item's
top-level fields; if a placeholder is missing, the item is skipped:

```json
{
  "name": "europepmc",
  "category": "academic",
  "kind": "json",
  "url": "https://www.ebi.ac.uk/europepmc/webservices/rest/search?query={query}&format=json&pageSize=10",
  "results": "resultList/result",
  "urlTemplate": "https://doi.org/{doi}",
  "fields": {
    "title": { "path": "title" },
    "url": { "path": "doi", "required": true },
    "snippet": { "path": "abstractText" }
  }
}
```

### Required fields

The `required: true` flag on a field makes the skip explicit: when the field is
missing or empty, the item is not counted as a result and is added to
`skipped` instead. Without `required`, a missing `url` or `title` still skips
the item, but the flag documents the intent.

### Skipped count

Search responses report `skipped` — the number of items dropped across all
engines because a required field was missing. In `web_search` it's returned in
`details.skipped`, so you can see when results are being silently dropped.

## Diagnostics

```
/websearch doctor            # config in force, engines, spent quotas, active parks
/websearch doctor --probe    # also ask every enabled engine one question
/websearch state clear       # delete the persisted quotas and parks
```

`doctor` reads the same config the tools read, so it shows what is actually in
force, including a project `pi-keyless-search.json`. `--probe` spends one request
per enabled engine and respects pacing and quotas. `state clear` deletes the
quota file and drops the session caches; the next search starts from zero.

## Development

```bash
npm install
npm run build          # tsc -> dist
npm test               # offline fixture tests, no network
npm run smoke          # live check against the real engines, needs network
node scripts/smoke.mjs --engines devto   # one engine, one query
node scripts/smoke.mjs --engines devto,zenodo --query "linear b"
node scripts/probe.mjs # one request per recipe: re-verify docs/engines.md rows
node scripts/probe.mjs --engines devto   # one engine, one request
npm run typecheck
```

The published package ships `src/`, `recipes/`, `README.md`, `CHANGELOG.md` and
`LICENSE`: pi loads the TypeScript entry point directly, so `dist/` is a build
artifact and is not published. See [CONTRIBUTING.md](CONTRIBUTING.md) for the
workflow and [SECURITY.md](SECURITY.md) for reporting a vulnerability.

The offline suite (`test/`) runs every engine and fetch path against a local
fixture server, so it is deterministic and CI-safe. `npm run smoke` is the live
check and is not part of the per-push CI: a scheduled workflow
(`.github/workflows/smoke.yml`, nightly) runs `node scripts/smoke.mjs --check`
and fails when an enabled category answers with zero results. Explicit engine
cases — `--engines devto`, and the opt-in engines in the default set — are
informational and never fail `--check`. A known, down
case is listed in `scripts/smoke-known-failures.json` with an expiry date
(`case`, `until`, `reason`); the entry is ignored once expired, so the case is
re-checked automatically. `PI_KEYLESS_SEARCH_SMOKE_KNOWN_FAILURES` points the list
elsewhere (used by the offline test of the `--check` path).

## Migrating from pi-webveil

`pi-keyless-search` registers the same two tool names as `pi-webveil`, so the two
cannot be installed together: the second registration conflicts. To switch:

1. Remove the old package: `pi uninstall npm:pi-webveil`, or delete
   `"npm:pi-webveil"` from `packages` in `~/.pi/agent/settings.json`.
2. Install this one: `pi install npm:pi-keyless-search`.
3. Rename the parameter: `web_search` takes `limit`, not `max_results`.
4. Move the config: `webveil.json` in a folder becomes `pi-keyless-search.json`;
   the global file moves to the path in [Config](#config). Keys are not
   identical: `max_results` is `limit` here (step 3), and a proxy/egress key
   has no meaning in this package — it has no proxy setting.

What is better here: `web_fetch` returns Markdown with links and code fences
and marks a cut page with `[truncated]`; PDFs are text-extracted; non-UTF-8
pages decode; per-engine quotas and rate-limit parks persist across restarts;
`/websearch doctor` shows what is in force; `web_search` takes a date range, a
page and a sort order where the engine supports them. What is not:
Cloudflare-protected sites that answer 403 to a plain HTTP client (npmjs.com,
stackoverflow.com, reddit.com) are refused here too — webveil's TLS
impersonation does not get them either (measured 2026-12-16) — and there is no
proxy/egress setting.

## License

MIT. See [LICENSE](LICENSE).
