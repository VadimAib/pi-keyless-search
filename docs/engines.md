# Engines: what was measured

Probes run 2026-12-13 from one machine, no API keys, no proxy, Chrome headers;
re-probed 2026-12-15 after the HTTP layer changed (manual redirects,
gzip/deflate/br, connect-time guard) and 2026-12-16 after Wiby was added.
Re-run before trusting a row: sites change. Commands: `npm run smoke` (one
query per enabled category plus a few opt-in engines) and
`node scripts/probe.mjs` (one request per recipe, full verdict list).

## Filters: what each API takes (measured 2026-12-16)

One request per row, 200 with a changed result set = the parameter was applied
(`.dev/measure-filters.mjs`, `.dev/measure-site.mjs`). `page` is the parameter
the recipe uses; `offset` means the recipe sends `(page-1)*limit`.

| Engine | date range | page | sort | domain (`site:`) |
|---|---|---|---|---|
| Crossref | `filter=from-pub-date:` / `until-pub-date:` ✓ | `offset` ✓ | `sort=published&order=desc` ✓ | ✗ (`query.container-title` only) |
| HN (Algolia) | `numericFilters=created_at_i>…` ✓ | `page` ✓ (0-based) | `search_by_date` endpoint ✓ (via `sort.dateUrl`, 2026-12-16) | `restrictSearchableAttributes=url` ✓, but it searches the URL field *instead of* the text |
| GitHub | `pushed:>дата` ✓ (297 471 → 163 865) | `page` ✓ | `sort=updated&order=desc` ✓ | `user:`/`org:` ✓; `repo:` → 422 |
| Open Library | ✗ — `first_publish_year` is an exact year (22 588 → 201), `last_publish_year` is ignored (total unchanged) | `page` ✓ | `sort=new` ✓ | ✗ |
| StackExchange | `fromdate`/`todate` (unix) ✓ | `page` ✓ | `sort=creation` ✓ | `site=` is the SE site, not a domain |
| npm | ✗ | `from` (offset) ✓ | ✗ | ✗ |
| Openverse | ✗ | `page` ✓ | ✗ | `source=flickr` ✓ |
| Zenodo | `publication_date:[…]` ✓ (101 268 → 6 410) | `page` ✓ | `sort=mostrecent` ✓ | ✗ |
| DOAJ | ✗ | `page` ✓ | `sort=created_date:desc` ✓ | ✗ |
| dev.to | ✗ | `page` ✓ | ✗ | ✗ |
| GitLab | ✗ | `page` ✓ | `order_by=created_at&sort=desc` ✓ | ✗ |
| Hugging Face | ✗ | ✗ (only `limit`) | `sort=lastModified&direction=-1` ✓ | ✗ |
| NuGet | ✗ | `skip` (offset) ✓ | ✗ | ✗ |
| Packagist / RubyGems / Docker Hub | ✗ | `page` ✓ | ✗ | ✗ |

RubyGems ignores the page size: `search.json` always answers 30 records and has
no size parameter (measured: `baseline 200 30 items`, `page=2 200 30 items`), so
its recipe declares no `limit` — a `limit` there would suggest control it does
not have.
| Internet Archive | `q=… AND date:[…]` ✓ (179 656 → 6 055) | `page` ✓ | ✗ | ✗ |
| CyberLeninka | ✗ | `from` in the POST body ✓ | ✗ | ✗ |
| Europe PMC | `FIRST_PDATE:[…]` in `query` ✓ — verified 2026-12-16: narrows the set, but slow (4–12 s, intermittent timeouts) | `cursorMark` (opaque, not wired) | `sort=P_PDATE_D desc` ✓ | ✗ |
| DuckDuckGo / Mwmbl / Wiby | ✗ | ✗ | ✗ | ✗ |

Two shapes, both declarative: a URL parameter (`{"param": "filter", "value":
"from-pub-date:{value}"}`) or a suffix on the search text (`{"query": "
pushed:>{value}"}`). Values that share a parameter are comma-joined, because
Crossref answers **400** to two `filter=` parameters and HN does the same to
two `numericFilters=` (measured).

Europe PMC keeps its `dateFilter` and `sort` declared: verified 2026-12-16 that
both are accepted — `FIRST_PDATE` narrows `hitCount` (3 577 678 → 259 857 for a
2024 range on `linear`), and `sort=P_PDATE_D desc` answers 200 in 548 ms with
dates descending. The engine is intermittently slow, though: the same requests
timed out at 15–20 s in this and the previous session, so it stays opt-in with
the `onTimeout` fallback; a range that times out fails as a timeout, not as a
silently unfiltered answer.

HN's date sort is a different endpoint, not a parameter: the recipe declares
it as `sort.dateUrl` (`https://hn.algolia.com/api/v1/search_by_date?…`), which
the runner uses in place of the plain `url` when `sort: "date"` is asked.
Verified 2026-12-16: `search_by_date` answers 200 with `created_at` descending
(see the `## Open questions` HN entry, closed 2026-12-16).

## Works: 200 + JSON, keyless

| Engine | Category | Limit seen | Notes |
|---|---|---|---|
| Crossref | academic | 1 req/s | `message/items`, title is an array (`title/0`) |
| Europe PMC | academic | — | `resultList/result`; opt-in since 2026-12-15 (slow on multi-word queries): 15 s timeout, then one retry with the first words at 10 s; the default `academic` chain is crossref + cyberleninka. In the same session the probe answered but the smoke case timed out on both attempts — flaky, hence opt-in |
| Zenodo | academic | — | `hits/hits` |
| DOAJ | academic | — | `results`, `bibjson` |
| CyberLeninka | academic | — | **POST** `/api/search` `{mode,q,size,from}` → `articles`; HTML page is JS-rendered |
| npm | code | — | `objects`, `package/*` |
| crates.io | code | — | `crates` |
| StackExchange | code | — | `items` |
| GitHub | code | 10/min without token | `items` |
| GitLab | code | — | array at root |
| RubyGems | code | — | array at root |
| Packagist | code | — | `results` |
| NuGet | code | — | `data` |
| Docker Hub | code | — | `results` |
| Hugging Face | code | — | array at root |
| Open Library | reference | — | `docs` |
| Internet Archive | reference | — | `response/docs` |
| HN (Algolia) | news | — | `hits` |
| dev.to | news | — | array at root; searches by `tag`, not full text. The runner reduces a query to 1–3 tags (`queryStyle: "tags"`): `linear b` → `tag=linear&tag=b` (AND). enabled by default (devto.json no longer has "disabled": true) |
| Openverse | media | — | `results`; enabled by default since 2026-12-15 (the only `media` engine) |
| DuckDuckGo | web | — | HTML (`html.duckduckgo.com/html/?q={query}`, `.result` items); the primary general `web` engine. Returns results for programming and documentation queries (`typescript` → typescriptlang.org, Wikipedia, W3Schools). Result links are `duckduckgo.com/l/?uddg=…` redirects that a browser follows; a plain HTTP client may get `400` on them, so treat the URL as a pointer and rely on the inline title/snippet. Probed: `WORKS`, ~10 results, ~1–2 s |
| Wiby | web | — | HTML (`blockquote:has(a.tlink)`); the narrow "classic web" fallback when DuckDuckGo or Mwmbl have nothing. Enabled by default since 2026-12-16. Probed 2026-12-16: `WORKS`, 10 results, ~1 s; an empty query answers "That's everything I could find" (matched by the `empty` selector) |
| Mwmbl | web | — | JSON (`api.mwmbl.org/api/v2/search/`); general web index but a 1000-requests/month per-IP quota with no key, so it can be spent. Kept as a fallback alongside DuckDuckGo and Wiby. |
| Wikipedia (ru, ja, zh, de, fr, es) | reference | — | Per-language Wikipedia API (`action=query&list=search`, `srlimit={limit}`). Probed 2026-12-16: WORKS for all six. `zh.wikipedia.org` (and other language editions) are blocked inside mainland China by the GFW; they work from elsewhere. |
| DuckDuckGo (ru, de, fr, es) | web | — | HTML (`html.duckduckgo.com/html/?q={query}&kl=xx-xx`). Probed 2026-12-16: WORKS for all four. |
| qiita-com | web | ja | HTML (`qiita.com/search?q={query}`, `h3 a` items). Probed 2026-12-16: WORKS. |
| t3n-de | web | de | HTML (`t3n.de/suche/?q={query}`, `a[href*="/news/"]` items). Probed 2026-12-16: WORKS. |
| pro-linux-de | web | de | HTML (`www.pro-linux.de/suche/?q={query}`, `li` items). Probed 2026-12-16: WORKS. |

### Not yet live-verified (disabled by default)

19 more recipes ship `"disabled": true` pending a live probe:
`baidu-baike`, `hudong`, `cnblogs`, `oschina`, `infoq-cn`, `coolshell`, `ruanyifeng`, `51cto`, `v2ex`, `segmentfault` (Chinese); `zenn-dev` (Japanese); `heise-de`, `golem-de` (German); `developpez-com`, `01net-com` (French); `barrapunto-com`, `meneame-net` (Spanish); `4pda-ru`, `habr-com` (Russian). Name them explicitly (`engines: [...]`), run `node scripts/probe.mjs --engines <name>` to verify, and after a successful probe flip `"disabled": true` to `false`.

### Live-probe results 2026-12-16

| Recipe | Language | Verdict | Notes |
|---|---|---|---|
| t3n-de | de | WORKS | `a[href*="/news/"]` items |
| pro-linux-de | de | WORKS | `li` items |
| baidu-baike | zh | FAILS | HTTP 404 on search URL |
| hudong | zh | FAILS | ready selector `.search_result` not found |
| cnblogs | zh | FAILS | HTTP 404 on search URL |
| oschina | zh | FAILS | ready selector `.search-item` not found |
| infoq-cn | zh | FAILS | ready selector `.search-item` not found |
| coolshell | zh | FAILS | request timeout |
| ruanyifeng | zh | FAILS | connection reset |
| 51cto | zh | FAILS | ready selector `.search-item` not found |
| v2ex | zh | FAILS | HTTP 403 blocked |
| segmentfault | zh | FAILS | ready selector `.search-result` not found |
| zenn-dev | ja | FAILS | ready selector `.SearchResult_item` not found |
| heise-de | de | FAILS | ready selector `.article` not found |
| golem-de | de | FAILS | ready selector `.news` not found |
| developpez-com | fr | FAILS | HTTP 404 on search URL |
| 01net-com | fr | FAILS | HTTP 403 blocked |
| barrapunto-com | es | FAILS | DNS not found |
| meneame-net | es | FAILS | ready selector `.news-summary` not found |
| 4pda-ru | ru | FAILS | DNS not found |
| habr-com | ru | FAILS | ready selector `.tm-article-snippet` not found |

## Does not work: do not retry without a new reason

Re-probed 2026-12-15: the 20 working recipes above were re-probed one request
each (`node scripts/probe.mjs`); these rows were not re-probed and keep their
2026-12-13 verdict unless a note says otherwise. Re-probed again 2026-12-16
after Wiby and the multilingual recipes were added: 34 recipes `WORKS`
(21 + 10 multilingual + qiita-com, t3n-de, pro-linux-de, `node scripts/probe.mjs`).

| Engine | Answer | Why |
|---|---|---|
| Wikipedia (en) / Wikidata | 429 | per-IP limit; their policy wants a UA with contact info. The per-language recipes `wikipedia-ru/ja/zh/de/fr/es` are separate engines and probed WORKS 2026-12-16 — except from mainland China, where `zh.wikipedia.org` and other editions are blocked by the GFW. |
| GDELT | 429 | 1 request per 5 seconds |
| Lobsters | 200 HTML | "Making sure you're not a bot!" |
| Maven Central | no answer | unreachable from the probe machine |
| Gutendex | no answer | unreachable |
| MusicBrainz | 503 | server busy; needs a UA with contact info |
| Nominatim | 629 | 1 req/s policy, limited |
| OpenAlex | 503 | "Anonymous search is paused" |
| Semantic Scholar | 429 | needs a key |
| DBLP | 202 HTML | bot check |
| Mojeek | 200 HTML | captcha page |
| Baidu Scholar | 403 | security verification |
| CNKI | TLS error | certificate/SNI mismatch |
| eLibrary | timeout | unreachable from the probe machine |
| DOAJ (HTML) | 403 | Cloudflare |
| BASE | 200 HTML | bot check |
| Stract | 404 | search is client-side (Svelte) |
| Right Dao | 200 | homepage only; no form in HTML |
| Marginalia | 200 HTML | bot challenge: "Wait A Moment … please wait 1 seconds" on both `search.` and `old-search.`; `api.marginalia.nu/public/search/…` did not answer within 12 s. Not usable as a plain recipe (needs a cookie/retry dance) |
| SciELO | 200 HTML | works, but the page is ~537 KB |

## Live checks

The probe machine rewrites some names: `example.com` resolves to
`127.0.0.1` and `www.w3.org` answers 403 from here. A `web_fetch` refusal of
`example.com` (connect-time guard) or a 403 from `www.w3.org` is that rewrite,
not an engine regression. Known-good hosts for live PDF/fetch checks: `orimi.com`,
`pdfobject.com`, `arxiv.org`.

## Cloudflare: what a plain client and a TLS-impersonating one get (2026-12-16)

Same URL, three clients: this package's `httpGet` (Chrome headers, Node TLS),
plain `fetch`, and `webveil` 0.17.0 with libcurl-impersonate 2.1.1
(`webveil doctor`: `impersonating: true`, target `chrome146`,
`libcurl/8.21.0-IMPERSONATE BoringSSL`).

| URL | this package | plain fetch | webveil (TLS impersonation) |
|---|---|---|---|
| `www.npmjs.com/package/cheerio` | 403 | 403 | **403** |
| `npmjs.com/package/cheerio` (apex) | 403 (after a 301 to www) | — | **200, real markdown** |
| `stackoverflow.com/questions/…` | 403 | 403 | 403 |
| `reddit.com/r/node/…` | 403 | 403 | 403 |
| `zhihu.com/question/…` | 403 | 403 | 403 |
| `medium.com/@nodejs/…` | 403 | 403 | 403 |
| `g2.com/products/…` | 403 | 403 | 403 |
| `github.com/cheeriojs/cheerio` (control) | 200, 335 165 B, 1042 ms | 200 | 200 |

Conclusion: TLS impersonation buys one site and only through its apex host, at
the cost of a 3.8 MB native package per platform (`@searchcast/libcurl-win32-x64`).
It is not adopted. The `__cf_bm` cookie from the apex redirect does not help a
Node client either (403 with and without it).

Working alternatives, all measured 200: `registry.npmjs.org/cheerio` (169 055 B
JSON with the readme), `api.stackexchange.com/2.3/questions/11227809?filter=withbody`
(4 585 B), `medium.com/feed/@nodejs` (50 835 B RSS). Reddit has none:
`.json` and `old.reddit.com` are 403 too.

### Working around Cloudflare (P2-15, implemented 2026-12-17)

`web_fetch` now tries a public API / feed mirror before giving up on a 403.
The map is declarative (`src/fetch.ts`, `CLOUDFLARE_ALTERNATES`) and covers:

| Blocked URL pattern | Alternative tried | Kind |
|---|---|---|
| `www.npmjs.com/package/<name>` | `https://registry.npmjs.org/<name>` | JSON (registry API, includes the readme) |
| `stackoverflow.com/questions/<id>` | `https://api.stackexchange.com/2.3/questions/<id>?filter=withbody&site=stackoverflow` | JSON (Stack Exchange API) |
| `medium.com/@<user>` | `https://medium.com/feed/@<user>` | RSS/Atom feed |

Example: `web_fetch("https://www.npmjs.com/package/cheerio")` returns 403 from
Cloudflare, then falls back to `registry.npmjs.org/cheerio` and returns the
package JSON (169 055 B measured). If every alternative also returns 403, the
error names the bot protection and lists the alternatives that were tried,
instead of a bare `HTTP 403`.

TLS impersonation (webveil, chrome146) remains not adopted: it reaches 200 only
on the `npmjs.com` apex and still 403 on `www.npmjs.com`, stackoverflow,
reddit, zhihu, medium and g2, at the cost of a 3.8 MB native package per
platform.

## Notes

- Pacing: a recipe's `minIntervalMs` spaces requests to that engine (GitHub 6000,
  Crossref 1000, Mwmbl 1000, Wiby 1000). A `429`/`403` with `Retry-After` or
  `X-RateLimit-Reset` parks the engine for that long; a wait over 10 s fails fast
  with a `rate limited` failure instead of hanging the call. The park is also
  written to the quota file, so it survives a restart; `cooldownEnabled: false`
  turns that persistence off independently of `quotaEnabled`.
- Query shaping: `queryStyle: "tags"` turns a free-text query into repeated
  `tag=` parameters (dev.to); `onTimeout` retries a timed-out query once with a
  shorter prefix (Europe PMC).
- Page size: `{limit}` in the URL is the call's `limit` capped by the recipe's
  `limit`. Before 2026-12-16 the size was hardcoded (`rows=10`, `per_page=10`, …)
  in 13 recipes, so `limit: 20` returned 10 results; measured after the change,
  `hn` with `limit: 20` returns 20.
- Egress: no proxy/Tor support, and none planned (decision 2026-12-16,
  reaffirmed 2026-12-17). Tor would break the per-IP quotas the engines rely on
  (Mwmbl 1000/month is per IP, shared by every Tor exit user) and Node has no
  built-in proxy for `http.request`, so it would mean a new dependency plus a
  rewrite of the HTTP layer. Revisit only if anonymity becomes a requirement.
- CyberLeninka needs the **full Chrome header set** (`sec-fetch-*`, `sec-ch-ua`): a bare
  Chrome UA gets 403, no UA gets 200, the full set gets 200.
- PubMed is two-step (`esearch` → `esummary`); the runner is one-step, so Europe PMC
  covers PubMed content instead. Re-confirmed 2026-12-15: esearch 522 ms +
  esummary 454 ms, both 200 without a key (3 req/s limit), but `esummary` has no
  abstract — a snippet would be journal/date/author only. Europe PMC, the
  one-step alternative, timed out on 3 of 4 requests in the same session. A
  dedicated `kind: "pubmed"` module is the cheapest way in if biomedical search
  becomes a requirement; a multi-step recipe DSL is not justified for one engine.
- Public SearXNG instances are not a usable default: `searx.be` returns HTML
  (`format=json` off), `searx.tiekoetter.com`, `search.bus-hit.me` and `priv.au`
  answer 429.
- Mwmbl has no API key: `api.mwmbl.org/api/v2/search/` ignores `key=` (same 200
  and the same body with and without it), `limit=` is ignored too, and there is
  no OpenAPI document (`/openapi.json` and `/docs` are 404). The 1000/month
  budget is per IP and cannot be raised from the client, so the answer to a
  spent quota is DuckDuckGo (primary) and Wiby (classic-web fallback), not a key.
