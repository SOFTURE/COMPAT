---
status: archived
roadmap_item: null
---

# Change: release-0-16-1

Source: the owner's word in the project chat (2026-12-24): fix the open issues and release a new version.
Release what merged since v0.16.0 as 0.16.1: each file of a ref read from git once (#232, closes #229).
`package.json` 0.16.0 -> 0.16.1, and the version references in `README.md` and `action.yml`. Merging the bump to
`master` lets `release.yml` publish it.

Scope: `package.json`, `package-lock.json`, `README.md`, `action.yml`, this archive folder.
Out of scope: any source change.

## Notes
- research skipped: `git log v0.16.0..origin/master` shows only PR #232.

## Roadmap handoff
- Status: done
- Done: release 0.16.1 (faster file reads from git)
