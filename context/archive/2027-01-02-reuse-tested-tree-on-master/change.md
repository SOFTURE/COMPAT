---
change_id: reuse-tested-tree-on-master
title: "No second test of an identical tree"
status: archived
roadmap_item: CU-2
branch: claude/adoring-darwin-dmq99n
created: 2027-01-02
updated: 2027-01-02
archived_at: 2027-01-02
---

## Intent
On a push to `master`, `gates` and `action` are skipped when the merged tree equals the tree of a pull request head whose CI was green; any other push, and a manual run, tests in full.

## Context
From `context/foundation/roadmap.md` (cockpit issue #249):

#### CU-2: No second test of an identical tree
- **Change ID:** `reuse-tested-tree-on-master`
- **Status:** ready
- **Outcome:** on a push to `master`, `gates` and `action` are skipped when the merged tree equals the tree of a pull request head whose CI was green; any other push, and a manual run, tests in full.
- **Saves (estimate):** about 27 min per quiet week (33 to 6), about 260 in a busy one (322 to 60), counting one minute per push for the lookup.
- **Prerequisites:** CU-1 (both lean on the other run of the same tree; CU-1 lands first, so a release still runs every gate).
- **Touches (estimate):** `.github/workflows/ci.yml`
- **Unknowns:** how `wt-main-ci.py` reads a run with skipped jobs; whether the lookup fits into an existing job.
- **Risk:** medium. Tests before the merge stay as they are. `master` loses its second run, which can catch an intermittent test; a failed, missing or unreadable lookup must fall back to the full run. `context-doctor` always runs.
- **Baseline:** the `ci-usage` report of the week before and the week after.

Measurement and causes: `context/archive/2027-01-02-ci-usage-report/research.md`.

## Constraints
- Owns: `.github/workflows/ci.yml`.
- Full gates before a merge and before a publish stay.

## Notes
- frame skipped: the measurement names the problem and the item its fix.
- Archived 2027-01-02: a push to `master` skips `gates` and `action` when pull request CI tested the same tree.

## Roadmap handoff
- **Status:** done
- **Done:** a push to `master` whose tree a green pull request already tested skips the gates and the action self-test
