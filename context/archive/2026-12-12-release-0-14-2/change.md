---
status: archived
roadmap_item: null
---

# Change: release-0-14-2

Source: the owner's word in the project chat (2026-12-12): release a new version.
Release the work merged since v0.14.1 as a patch: `package.json` 0.14.1 -> 0.14.2, and the version references
in `README.md` and `action.yml`. Merging the bump to `master` lets `release.yml` publish it.

Scope: `package.json`, `package-lock.json`, `README.md`, `action.yml`, this archive folder.
Out of scope: any source change.

## Notes
- research skipped: `git diff 0a85db0..origin/master` (the v0.14.1 release commit) is the research; under `src/` it
  only removes unused exported types and un-exports module-local symbols. The package ships only the CLI binary
  (no library entry point), so the CLI behaves the same.

## Roadmap handoff
- Status: done
- Done: release 0.14.2 (dependency bumps, neutral docs placeholder, review cleanups since v0.14.1)
