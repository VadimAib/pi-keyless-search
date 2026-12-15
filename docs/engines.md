# Engines: what was measured

Probes run 2026-12-13 from one machine, no API keys, no proxy, Chrome headers.
Re-run before trusting a row: sites change.

## Works: 200 + JSON, keyless

| Engine | Category | Limit seen | Notes |
|---|---|---|---|
| Crossref | academic | 1 req/s | `message/items`, title is an array (`title/0`) |
| Europe PMC | academic | — | `resultList/result` |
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
| dev.to | news | — | array at root |
| Openverse | media | — | `results` |

## Does not work: do not retry without a new reason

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

## Notes

- Pacing: a recipe's `minIntervalMs` spaces requests to that engine (GitHub 6000,
  Crossref 1000, Mwmbl 1000). A `429`/`403` with `Retry-After` or
  `X-RateLimit-Reset` parks the engine for that long; a wait over 10 s fails fast
  with a `rate limited` failure instead of hanging the call.
- CyberLeninka needs the **full Chrome header set** (`sec-fetch-*`, `sec-ch-ua`): a bare
  Chrome UA gets 403, no UA gets 200, the full set gets 200.
- PubMed is two-step (`esearch` → `esummary`); the runner is one-step, so Europe PMC
  covers PubMed content instead.
- Public SearXNG instances are not a usable default: `searx.be` returns HTML
  (`format=json` off), `searx.tiekoetter.com`, `search.bus-hit.me` and `priv.au`
  answer 429.
