# Security

## Reporting

Report a vulnerability privately through GitHub's
[security advisories](https://github.com/VadimAib/pi-websearch/security/advisories/new)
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
- A `pi-websearch.json` in the project folder is read only when pi reports the
  project as trusted; an untrusted checkout cannot redirect a query.
- No API keys are read or stored. The only persisted file is the quota/cooldown
  state (`%LOCALAPPDATA%\pi-websearch\quota.json` on Windows,
  `~/.cache/pi-websearch/quota.json` elsewhere), which holds engine names,
  counters and park timestamps — no queries, no results.

## Out of scope

- A page that serves malicious content: the text is returned to the model, not
  executed. Scripts, styles and iframes are dropped before rendering.
- Sites that block plain HTTP clients (Cloudflare 403): a refusal, not a
  vulnerability.
