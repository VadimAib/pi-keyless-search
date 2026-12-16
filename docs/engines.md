# Engines: what was measured

Probes run 2026-12-13 from one machine, no API keys, no proxy, Chrome headers;
re-probed 2026-12-15 after the HTTP layer changed (manual redirects,
gzip/deflate/br, connect-time guard). Re-run before trusting a row: sites
change. Commands: `npm run smoke` (one query per enabled category plus a few
opt-in engines) and `node scripts/probe.mjs` (one request per recipe, full
verdict list).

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
| dev.to | news | — | array at root; searches by `tag`, not full text. The runner reduces a query to 1–3 tags (`queryStyle: "tags"`): `linear b` → `tag=linear&tag=b` (AND). Still off by default |
| Openverse | media | — | `results`; enabled by default since 2026-12-15 (the only `media` engine) |

## Does not work: do not retry without a new reason

Re-probed 2026-12-15: the 20 working recipes above were re-probed one request
each (`node scripts/probe.mjs`); these rows were not re-probed and keep their
2026-12-13 verdict unless a note says otherwise.

| Engine | Answer | Why |
|---|---|---|
| Wikipedia / Wikidata | 429 | per-IP limit; their policy wants a UA with contact info |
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
| SciELO | 200 HTML | works, but the page is ~537 KB |

## Live checks

The probe machine rewrites some names: `example.com` resolves to
`127.0.0.1` and `www.w3.org` answers 403 from here. A `web_fetch` refusal of
`example.com` (connect-time guard) or a 403 from `www.w3.org` is that rewrite,
not an engine regression. Known-good hosts for live PDF/fetch checks: `orimi.com`,
`pdfobject.com`, `arxiv.org`.

## Notes

- Pacing: a recipe's `minIntervalMs` spaces requests to that engine (GitHub 6000,
  Crossref 1000, Mwmbl 1000). A `429`/`403` with `Retry-After` or
  `X-RateLimit-Reset` parks the engine for that long; a wait over 10 s fails fast
  with a `rate limited` failure instead of hanging the call. The park is also
  written to the quota file, so it survives a restart; `cooldownEnabled: false`
  turns that persistence off independently of `quotaEnabled`.
- Query shaping: `queryStyle: "tags"` turns a free-text query into repeated
  `tag=` parameters (dev.to); `onTimeout` retries a timed-out query once with a
  shorter prefix (Europe PMC).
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
