# pi-websearch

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

`pi-websearch` is a [pi package](https://pi.dev). Install it into pi:

```bash
pi install npm:pi-websearch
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
| `limit` | Maximum results (default 10). |
| `mode` | `all` (default for a category) queries every enabled engine and merges; `first` (default for an explicit list) stops at the first answer. |

**Merging.** In `all` mode, up to three engines run at once. Their answers are
interleaved by rank (first result of each engine, then second, …) and
duplicates are dropped by normalised URL before the limit is applied. Every
result names its engine; every engine that did not contribute is listed under
`failures` with a reason.

**Cache.** A repeated identical query within the session is answered from an
in-memory cache (TTL 5 minutes, 100 entries) without touching the network, so
iterating on a question does not re-spend per-IP quotas (Mwmbl 1000/month,
GitHub 10/minute). A cache hit returns the stored answer with `cached: true`.

**Pacing.** A recipe can set `minIntervalMs` to space requests to that engine;
the pacer is session-wide and shared by concurrent searches. GitHub is paced at
6 s (10/minute), Crossref and Mwmbl at 1 s. A blocked answer that carries
`Retry-After` or `X-RateLimit-Reset` parks the engine for that long, and a wait
longer than 10 s fails fast with a `rate limited` failure instead of hanging the
call. Pacing regulates frequency, not a monthly quota: Mwmbl's 1000/month still
relies on the cache.

### `web_fetch`

| Param | Meaning |
|---|---|
| `url` | The page to fetch. |

Returns the page title and readable text. The body is read by content type:
HTML is stripped to text, plain text / Markdown / JSON / XML are returned as-is,
and PDFs are text-extracted (via `unpdf`, a pdfjs-based extractor: encrypted
files with an empty user password work, and subset fonts without a ToUnicode
CMap come out correct; a scanned PDF with no text layer returns a clear error
instead of noise). At most `pdfMaxPages` pages (default 20, capped at 20) are
read. Other binary types are refused
with the type named. The charset is read from the `Content-Type` header or the
document's `<meta>` tag, so non-UTF-8 pages (e.g. Windows-1251 Russian, GBK
Chinese) decode correctly. Responses are capped at 5 MB and 30 000 characters.
A repeated fetch of the same URL is answered from the session page cache
(TTL 5 minutes, 100 entries, `details.cached: true` on a hit) instead of
re-hitting the network; a stale page is refetched.

Private hosts (loopback, `10/8`, `192.168/16`, link-local, `.local`) are refused.
The check runs inside the DNS lookup, so the address that is validated is the
address the socket connects to: a redirect, or a name that changes its answer
between check and connect (DNS rebinding), cannot reach a private address. The
original URL and every redirect hop are also checked by name.

## Built-in engines

20 recipes ship in `recipes/core/`. Nine are enabled by default; the other eleven
are present but off until you name them (or clear `disabled`).

| Category | Enabled by default |
|---|---|
| `academic` | crossref, europepmc, cyberleninka |
| `code` | github, npm, stackexchange |
| `reference` | openlibrary |
| `news` | hn |
| `web` | mwmbl |

Opt-in (add to `engines`, or remove from `disabled`): zenodo, doaj, devto,
internet archive (`archive`), gitlab, huggingface, nuget, packagist, rubygems,
dockerhub, openverse.

Which endpoints actually work changes over time; the probe table with reasons
lives in [`docs/engines.md`](docs/engines.md).

## Config

Options live in `~/.config/pi-websearch/config.json` (override the path with
`PI_WEBSEARCH_CONFIG`):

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
  "quotaFile": "./quota.json",
  "quota": {"mwmbl": {"limit": 1000, "window": "month"}},
  "quotaEnabled": true,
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
  "url": "https://api.example.com/search?q={query}",
  "results": "items",
  "fields": {
    "title": { "path": "title" },
    "url": { "path": "link" },
    "snippet": { "path": "excerpt" }
  },
  "limit": 10,
  "timeoutMs": 15000,
  "order": 50,
  "minIntervalMs": 1000
}
```

`kind: "html"` instead of `"json"` uses CSS selectors: `item` names one result,
`fields` use `selector` (and optionally `attr`, e.g. `href`), and optional
`ready` / `empty` / `blocked` selectors mark rendered, no-results, and
challenge pages. See `src/types.ts` for the full field set.

`minIntervalMs` spaces requests to one engine (session-wide). Set it to the
engine's published rate: GitHub 10/minute is `6000`, Crossref 1/second is
`1000`. A `429`/`403` with `Retry-After` or `X-RateLimit-Reset` parks the engine
for that long automatically. A config `"minIntervalMs": {"mwmbl": 2000}`
overrides the recipe field by engine name.

### Persisted quotas

A recipe can set `"quota": {"limit": 1000, "window": "month"}` (or
`"window": "day"`): one reservation is taken from a persisted counter before
each request, so a monthly spend survives restarts that the session pacer
cannot. The counter lives in `%LOCALAPPDATA%\pi-websearch\quota.json`
(Windows) or `~/.cache/pi-websearch/quota.json`; `PI_WEBSEARCH_STATE` or the
config `quotaFile` points it elsewhere. A `429` exhausts the engine's whole
window, so the next search fails fast with `quota exhausted` instead of
spending another request. Mwmbl ships with 1000/month; StackExchange with
300/day. Config overrides: `quota` (per-engine), `quotaFile`, `quotaEnabled`
defaults to `true`.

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

## Development

```bash
npm install
npm run build          # tsc -> dist
npm test               # offline fixture tests, no network
npm run smoke          # live check against the real engines, needs network
node scripts/probe.mjs # one request per recipe: re-verify docs/engines.md rows
npm run typecheck
```

The offline suite (`test/`) runs every engine and fetch path against a local
fixture server, so it is deterministic and CI-safe. `npm run smoke` is the live
check and is not part of the per-push CI: a scheduled workflow
(`.github/workflows/smoke.yml`, nightly) runs `node scripts/smoke.mjs --check`
and fails when an enabled category answers with zero results. A known, down
case is listed in `scripts/smoke-known-failures.json` with an expiry date
(`case`, `until`, `reason`); the entry is ignored once expired, so the case is
re-checked automatically. `PI_WEBSEARCH_SMOKE_KNOWN_FAILURES` points the list
elsewhere (used by the offline test of the `--check` path).

## License

MIT. See [LICENSE](LICENSE).
