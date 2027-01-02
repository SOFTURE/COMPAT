---
change_id: cache-oasdiff-binary
title: "Cached oasdiff binary"
status: archived
roadmap_item: CU-3
branch: claude/adoring-darwin-dmq99n
created: 2027-01-02
updated: 2027-01-02
archived_at: 2027-01-02
---

## Intent
The gates jobs restore oasdiff from the Actions cache, keyed by its version, the Go version and the runner OS, and compile it only on a miss.

## Context
From `context/foundation/roadmap.md` (cockpit issue #249):

#### CU-3: Cached oasdiff binary
- **Change ID:** `cache-oasdiff-binary`
- **Status:** ready
- **Outcome:** the gates jobs restore oasdiff from the Actions cache, keyed by its version, the Go version and the runner OS, and compile it only on a miss.
- **Saves (estimate):** about 2 min per quiet week, about 80 in a busy one (pull request gates only, after CU-2), and about 27 s off every gates job.
- **Prerequisites:** CU-2 (same file).
- **Touches (estimate):** `.github/workflows/ci.yml`, `.github/workflows/release.yml`
- **Unknowns:** none.
- **Risk:** low. The release path keeps compiling from source, so a cache never feeds a published package.
- **Baseline:** the `ci-usage` report of the week before and the week after.

Measurement and causes: `context/archive/2027-01-02-ci-usage-report/research.md`.

## Constraints
- Owns: `.github/workflows/ci.yml`, `.github/workflows/release.yml`.
- Full gates before a merge and before a publish stay.

## Notes
- frame skipped: the measurement names the problem and the item its fix.
- Archived 2027-01-02: the gates jobs read compiled oasdiff from the Actions cache; a release still compiles it.

## Roadmap handoff
- **Status:** done
- **Done:** the gates jobs restore compiled oasdiff from the Actions cache and compile it only on a miss
