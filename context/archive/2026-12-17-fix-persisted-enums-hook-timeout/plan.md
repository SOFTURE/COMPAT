# Plan: fix-persisted-enums-hook-timeout

Input: change.md, research.md. Complexity: trivial (one helper, one config key).

## Goal
1. `createRepo` spawns one `git rm` and one `git add` per commit instead of one per file; every test that uses it
   still passes;
2. `vitest.config.ts` sets `hookTimeout: 60_000`, the same budget as `testTimeout`;
3. every gate in `context/workflow.json` passes, and CI on the pull request is green.

## Decisions (auto)
- Fix both the cause (process count) and the budget: the helper change removes most children, the hook budget
  matches the test budget so a slow runner no longer fails setup sooner than the test itself.
- No new test: the change is in test infrastructure; the 45 files that use `createRepo` are its test.

## Progress
- [x] Helper batches `git add` / `git rm` per commit
- [x] `hookTimeout: 60_000`
- [x] Gates: typecheck, lint, test (1366 passed, 24 skipped, 112 files); language scan of the diff (no hits)
