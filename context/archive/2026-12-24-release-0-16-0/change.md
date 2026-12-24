---
status: archived
roadmap_item: null
---

# Change: release-0-16-0

Source: the owner's word in the project chat (2026-12-24): release now the oasdiff 1.46 pin that is on `master`.
Release what merged since v0.15.0 as 0.16.0: oasdiff v1.46.0 (#230), GitHub Actions on Node.js 24 (#228) and the
`@softure-ai/skills` bumps (#224, #226). `package.json` 0.15.0 -> 0.16.0, and the version references in `README.md`
and `action.yml`. Merging the bump to `master` lets `release.yml` publish it.

Scope: `package.json`, `package-lock.json`, `README.md`, `action.yml`, this archive folder.
Out of scope: any source change.

## Notes
- research skipped: the bodies of #228 and #230 list what changed for consumers; `git log v0.15.0..origin/master`
  confirms only those pull requests and the skills bumps landed.

## Roadmap handoff
- Status: done
- Done: release 0.16.0 (oasdiff 1.46, actions on Node.js 24)
