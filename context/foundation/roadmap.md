---
project: "SOFTURE COMPAT"
roadmap: ci-usage
version: 2
status: ready
prd_version: null
updated: 2027-01-02
---

# Roadmap ci-usage: fewer CI minutes for the same checks

> Run-wide orders, read by orchestrators (not parsed):
> - Push main branch: no
> - Archive roadmap: at the end
> - Release: no
> - Parallelism: one at a time (the items share `ci.yml` and `release.yml`)

Source: cockpit issue #249; started by cockpit issue #252 (2027-01-02). Measurement: `context/archive/2027-01-02-ci-usage-report/research.md`.

**Priority: low.** The repository is public and uses only free GitHub-hosted runners, so these minutes cost $0. The gain is
shorter queues and faster results, not money.

| | Now | After CU-1..CU-3 (estimate) |
| --- | ---: | ---: |
| Quiet week (2026-12-26 to 2027-01-02, 6 merges) | 121 min | about 82 min |
| Busy week (2026-12-19 to 2026-12-26, 51 merges) | 1045 min | about 655 min |

Must not be lost: the full gates on both Node versions before a merge, every gate before a publish, `context-doctor` on
every pull request and push, CodeQL.

## At a glance

| ID | Change | Outcome | Depends on | Mode | Status |
| --- | --- | --- | --- | --- | --- |
| **CU-1** | `release-gates-only-when-pending` | the release workflow runs the gates only when there is a version to release | — | autonomous | done |
| **CU-2** | `reuse-tested-tree-on-master` | a push to `master` whose tree a green pull request already tested does not test it again | CU-1 | autonomous | done |
| **CU-3** | `cache-oasdiff-binary` | CI restores the oasdiff binary from the cache instead of compiling it in every job | CU-2 | autonomous | done |

## Order
CU-1 is the safest. CU-2 saves the most and changes what `master` CI proves, so it follows with CU-1 in place. CU-3 last:
after CU-2 fewer jobs compile oasdiff.

## Items

### CU-1: Release gates only when a release is pending
- **Change ID:** `release-gates-only-when-pending`
- **Status:** done
- **Outcome:** `validate` in `release.yml` skips the Go setup, oasdiff, install, gates, build, pack and upload when its "Check what is not released yet" step finds nothing to release.
- **Saves (estimate):** about 10 min per quiet week (16 to 6), about 50 in a busy one (109 to 57).
- **Prerequisites:** none.
- **Touches (estimate):** `.github/workflows/release.yml`, `test/action.test.ts` (reads that file)
- **Unknowns:** whether any reader expects the `package` artifact of a run that released nothing.
- **Risk:** a release must never go out untested: every gate stays mandatory when a release is pending. Low: CI runs the same gates on the same commit.
- **Baseline:** the `ci-usage` report of the week before and the week after.
- **Input:** context/changes/release-gates-only-when-pending/change.md

### CU-2: No second test of an identical tree
- **Change ID:** `reuse-tested-tree-on-master`
- **Status:** done
- **Outcome:** on a push to `master`, `gates` and `action` are skipped when the merged tree equals the tree of a pull request head whose CI was green; any other push, and a manual run, tests in full.
- **Saves (estimate):** about 27 min per quiet week (33 to 6), about 260 in a busy one (322 to 60), counting one minute per push for the lookup.
- **Prerequisites:** CU-1 (both lean on the other run of the same tree; CU-1 lands first, so a release still runs every gate).
- **Touches (estimate):** `.github/workflows/ci.yml`
- **Unknowns:** how `wt-main-ci.py` reads a run with skipped jobs; whether the lookup fits into an existing job.
- **Risk:** medium. Tests before the merge stay as they are. `master` loses its second run, which can catch an intermittent test; a failed, missing or unreadable lookup must fall back to the full run. `context-doctor` always runs.
- **Baseline:** the `ci-usage` report of the week before and the week after.
- **Input:** context/changes/reuse-tested-tree-on-master/change.md

### CU-3: Cached oasdiff binary
- **Change ID:** `cache-oasdiff-binary`
- **Status:** done
- **Outcome:** the gates jobs restore oasdiff from the Actions cache, keyed by its version, the Go version and the runner OS, and compile it only on a miss.
- **Saves (estimate):** about 2 min per quiet week, about 80 in a busy one (pull request gates only, after CU-2), and about 27 s off every gates job.
- **Prerequisites:** CU-2 (same file).
- **Touches (estimate):** `.github/workflows/ci.yml`, `.github/workflows/release.yml`
- **Unknowns:** none.
- **Risk:** low. The release path keeps compiling from source, so a cache never feeds a published package.
- **Baseline:** the `ci-usage` report of the week before and the week after.
- **Input:** context/changes/cache-oasdiff-binary/change.md

## Not taken
- **CodeQL** (23 min in the quiet week): a security check, free here; it stays on pull requests, pushes and its schedule.
- **Fewer package bumps:** all six merges of the quiet week were `@softure-ai/skills` bumps, about 20 min each. Their pace is
  set outside this repository; batching them would save more than any item above in a quiet week.
- **One Node version on pull requests:** the package supports Node 22 and later, so both stay tested before a merge.
- **Path filters for `context/` and docs:** no merge in either week changed only those.

## Before the next release

## Owner decisions and checks

## Done
- **CU-1** `release-gates-only-when-pending`: the release workflow runs its gates, build and pack only when a version is waiting to be released; archived in `archive/2027-01-02-release-gates-only-when-pending/`
- **CU-2** `reuse-tested-tree-on-master`: a push to `master` whose tree a green pull request already tested skips the gates and the action self-test; archived in `archive/2027-01-02-reuse-tested-tree-on-master/`
- **CU-3** `cache-oasdiff-binary`: the gates jobs restore compiled oasdiff from the Actions cache and compile it only on a miss; archived in `archive/2027-01-02-cache-oasdiff-binary/`
