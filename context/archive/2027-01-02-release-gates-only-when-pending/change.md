---
change_id: release-gates-only-when-pending
title: "Release gates only when a release is pending"
status: archived
roadmap_item: CU-1
branch: claude/adoring-darwin-dmq99n
created: 2027-01-02
updated: 2027-01-02
archived_at: 2027-01-02
---

## Intent
`validate` in `release.yml` skips the Go setup, oasdiff, install, gates, build, pack and upload when its "Check what is not released yet" step finds nothing to release.

## Context
From `context/foundation/roadmap.md` (cockpit issue #249):

#### CU-1: Release gates only when a release is pending
- **Change ID:** `release-gates-only-when-pending`
- **Status:** ready
- **Outcome:** `validate` in `release.yml` skips the Go setup, oasdiff, install, gates, build, pack and upload when its "Check what is not released yet" step finds nothing to release.
- **Saves (estimate):** about 10 min per quiet week (16 to 6), about 50 in a busy one (109 to 57).
- **Prerequisites:** none.
- **Touches (estimate):** `.github/workflows/release.yml`, `test/action.test.ts` (reads that file)
- **Unknowns:** whether any reader expects the `package` artifact of a run that released nothing.
- **Risk:** a release must never go out untested: every gate stays mandatory when a release is pending. Low: CI runs the same gates on the same commit.
- **Baseline:** the `ci-usage` report of the week before and the week after.

Measurement and causes: `context/archive/2027-01-02-ci-usage-report/research.md`.

## Constraints
- Owns: `.github/workflows/release.yml`, `test/action.test.ts` (reads that file).
- Full gates before a merge and before a publish stay.

## Notes
- frame skipped: the measurement names the problem and the item its fix.
- Archived 2027-01-02: `validate` stops after the lookup when nothing is pending.

## Roadmap handoff
- **Status:** done
- **Done:** the release workflow runs its gates, build and pack only when a version is waiting to be released
