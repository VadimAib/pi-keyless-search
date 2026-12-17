# Archived recipes

These recipes were shipped in `recipes/core/` with `"disabled": true` but fail
every live probe (404, missing `ready` selector, 403, ECONNRESET, …). They are
kept here for reference and are **not** loaded by the package — only
`recipes/core/` is the built-in catalogue.

| Recipe | Language | Reason (from live probe, 2026-12-17) |
|---|---|---|
| `baidu-baike` | zh | Baidu Baike HTML changed; no working selector |
| `hudong` | zh | Site returns 404 for search results |
| `cnblogs` | zh | Anti-bot challenge, no keyless bypass |
| `oschina` | zh | HTML structure changed; `ready` selector missing |
| `infoq-cn` | zh | 403 / bot protection |
| `coolshell` | zh | Connection reset (ECONNRESET) |
| `ruanyifeng` | zh | 404 — search endpoint retired |
| `51cto` | zh | Anti-bot challenge |
| `v2ex` | zh | 403 / bot protection |
| `segmentfault` | zh | Anti-bot challenge, no working selector |
| `zenn-dev` | ja | Anti-bot challenge |
| `heise-de` | de | 403 / bot protection |
| `golem-de` | de | Anti-bot challenge |
| `developpez-com` | fr | 403 / bot protection |
| `01net-com` | fr | Anti-bot challenge |
| `barrapunto-com` | es | Site dead / 404 |
| `meneame-net` | es | 403 / bot protection |
| `4pda-ru` | ru | Anti-bot challenge, login required |
| `habr-com` | ru | Anti-bot challenge, no per-article fallback |

To revive one, fix the selectors / move it back to `recipes/core/` with
`"disabled": false` and a passing probe. Until then it stays archived.
