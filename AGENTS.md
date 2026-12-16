# pi-keyless-search — project rules

Project-specific rules. Override the global `~/.pi/agent/AGENTS.md` where they disagree.

## Commits and remote writes

No `git commit` / `git push` and no remote writes without an explicit yes from the
human in this conversation. (See global rules.)

## Publishing to npm

Before `npm publish`, always check the published version (`npm view pi-keyless-search
version`) against `package.json` version. If they match (or the package already
exists at that version), bump first:

1. `npm version minor|major|patch -m "chore(release): bump version to %s"` — this
   commits `package.json`/`package-lock.json` and creates an annotated tag.
2. `git push origin main` and `git push origin <tag>`.
3. Only then `npm publish`.

Never publish over an already-published version (npm rejects it: "You cannot
publish over the previously published versions").
