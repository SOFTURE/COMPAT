# Plan: reuse-tested-tree-on-master

Input: change.md, research.md. Complexity: medium (it decides what `master` CI proves).

## Goal
A merge whose exact files were tested green on the pull request runs the lookup and `context-doctor` only. Everything
else runs in full.

## Approach
`scripts/find-tested-tree.sh` answers `tested=true` only when all hold: a two-parent merge, equal trees, nothing on
`master` that the head lacks at any point, the head of exactly this merged pull request into `master`, and its newest CI
run green on the first attempt. `gates` and `action` skip on that answer alone. Rejected: an artifact naming the tested
tree, because any pull request could upload one.

## Risks and rollback
- A wrong `true`: each condition has a test. A failed or skipped lookup leaves the output empty, so CI runs in full.
- An intermittent test loses its second run on `master`: a pull request green only on a re-run does not count as
  tested, and a manual run always tests in full. A release runs every gate itself.
- Rollback: revert.

## Decisions (auto)
- First attempt only: a pass on a re-run is a bug signal, so `master` tests again.

## Progress

### Phase 1: Script, workflow and tests

#### Automated
- [x] 1.1 Script with a test for each condition, against real git repositories
- [x] 1.2 Workflow conditions asserted: both jobs, pull requests, manual runs, `context-doctor`
- [x] 1.3 Script run on the live API: #248, #250 and #253 tested, #230 not
- [x] 1.4 Gates green (typecheck, lint, test with real oasdiff, build, test:pack)
