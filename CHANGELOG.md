# Changelog

All notable changes to this package. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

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
- A `pi-websearch.json` in the project folder overrides the global config key
  by key (trusted projects only).
- Offline test suite (fixture server, no network), nightly live smoke check,
  and `probe`/`smoke` scripts.

### Notes

- A failed tool call is an error result (`isError: true`, `details.ok: false`),
  not a successful answer that starts with the tool name.
- An engine that answers with nothing is not a failure: the tool returns
  `No results.` and `failures` stays empty.
