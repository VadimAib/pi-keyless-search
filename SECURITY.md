# Security

## Reporting

Report a vulnerability privately through GitHub's
[security advisories](https://github.com/VadimAib/pi-keyless-search/security/advisories/new)
rather than a public issue. Include the tool call, the URL or recipe involved,
and what an attacker gains. Expect an answer within a week.

## What this package does with the network

- `web_fetch` refuses private hosts (loopback, `10/8`, `172.16/12`,
  `192.168/16`, link-local, `.local`) and checks the address inside the DNS
  lookup, so the address that is validated is the address the socket connects
  to. Every redirect hop is checked again, by name and by address. The guard is
  a test seam only (`allowPrivate`) and is never reachable from a tool call.
- Responses are capped at 5 MB and the returned text at `maxChars`.
- Search engines are plain recipes: a URL template, a method, field paths. A
  recipe can point at any host, so a recipe directory is trusted input.
- A `pi-keyless-search.json` in the project folder is read only when pi reports the
  project as trusted; an untrusted checkout cannot redirect a query.
- No API keys are read or stored. The only persisted file is the quota/cooldown
  state (`%LOCALAPPDATA%\pi-keyless-search\quota.json` on Windows,
  `~/.cache/pi-keyless-search/quota.json` elsewhere), which holds engine names,
  counters and park timestamps — no queries, no results.

## Out of scope

- A page that serves malicious content: the text is returned to the model, not
  executed. Scripts, styles and iframes are dropped before rendering.
- Sites that block plain HTTP clients (Cloudflare 403): a refusal, not a
  vulnerability. Measured 2026-12-16: TLS impersonation does not get them
  either, so this is not a gap this package can close cheaply.

## Known advisories in dependencies

`npm audit` reports 4 moderate advisories in `css-what@6.2.2`, pulled in by
`cheerio@1.2.0` (the latest). The advisories need an attacker-controlled CSS
selector: one re-emits raw structural delimiters, two overflow the parser on a
deeply nested selector. Selectors here come only from a recipe, which is
trusted config (see above), and no tool parameter reaches the selector parser.
`npm audit fix --force` would downgrade `cheerio` to 0.22.0, which is worse than
the advisory, so the finding is accepted until `cheerio` updates `css-what`.
