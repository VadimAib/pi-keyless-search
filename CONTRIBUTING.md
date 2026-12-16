# Contributing

Thanks for looking. This is a small package with a bias for minimalism: a
feature has to earn its dependency, its code and its tokens in the prompt.

## Setup

```bash
npm install
npm run typecheck
npm run build      # tsc -> dist; the tests import dist/
npm test           # offline, no network
```

`npm test` runs every engine and fetch path against a local fixture server, so
it is deterministic and safe in CI. `npm run smoke` is the live check against
the real engines and needs network; it is not part of the per-push CI.

## Adding an engine

Most engines need no code: drop a JSON recipe in `recipes/core/` (or in a
directory named by `config.recipes`). See the README for the shape, and
`src/types.ts` for every field. Then:

1. `node scripts/probe.mjs --engines <name>` — one request, verdict `WORKS`.
2. Add the row to `docs/engines.md` with what was measured, including the
   failures: a "does not work" row with a reason is worth as much as a working
   one.
3. Add an offline test if the engine has a shape worth pinning (an HTML recipe
   should get a fixture page).

An engine that needs a special request shape (a second step, a signature) is a
reason to extend the recipe schema, not to add a branch by engine name in the
runner.

## Changing code

- Keep the offline suite green and add a test for the behaviour you changed.
  A bug fix without a test that fails before it is a bug that comes back.
- Update the README and `docs/engines.md` in the same commit as the code.
- Write in English: code, comments, docs, commit messages.
- Numbers need a source: a price list, a report, or the command that measured
  them. "Faster" needs a before and after.

## Reporting a problem

Open an issue with the tool call, what came back, and what you expected. For a
security problem, follow [SECURITY.md](SECURITY.md) instead of opening an
issue.
