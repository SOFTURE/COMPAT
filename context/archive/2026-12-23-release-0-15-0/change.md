---
status: archived
roadmap_item: null
---

# Change: release-0-15-0

Source: the owner's word in the project chat (2026-12-23): file the findings that belong to other packages, then
prepare a release. The security and quality review (cockpit issue #178) ended with `master` ready to release and
suggested a minor version.
Release the fixes merged since v0.14.2 (#179 to #219, #222) as 0.15.0: `package.json` 0.14.2 -> 0.15.0, and the
version references in `README.md` and `action.yml`. Merging the bump to `master` lets `release.yml` publish it.

Scope: `package.json`, `package-lock.json`, `README.md`, `action.yml`, this archive folder.
Out of scope: any source change.

## Notes
- research skipped: the result comment of #178 lists what changed since v0.14.2 and the notes the release needs;
  `git log v0.14.2..origin/master` confirms only those pull requests landed.
- No finding of the review lies in another SOFTURE package, so nothing was filed elsewhere.

## Roadmap handoff
- Status: done
- Done: release 0.15.0 (fixes of the security and quality review since v0.14.2)
