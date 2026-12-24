# Plan: cache-ref-tree-reads

Input: change.md, research.md. Complexity: small.

## Goal
1. `RefTree.readFile` asks git once per path and tree; later calls get the same result;
2. a test in `test/git/ref-tree.test.ts` fails without that (a second read must not need git);
3. the slow case of #229 stays well inside its 60 s timeout on a 4-core machine;
4. every gate passes, plus the PR's CI.

## Decisions (auto)
- Fix the cause in `ref-tree.ts`, not the test: the test is unchanged and still checks every kind in one case.
- Cache the promise per path, so parallel reads of one file share one git call; a failed read is cached too (the same
  commit fails the same way).
- File contents stay in memory for the run; a check reads source files of a few repositories' worth, so no limit.

## Progress
- [x] Test "reads a file from git once, however often it is asked for": fails before the fix, passes after
- [x] `readFile` memoised per path in `openRefTree`
- [x] #229 case: 42 s -> 4.1 s, the file 98 s -> 33 s (`npx vitest run test/layers/sql-migrations/moved-migrations.test.ts`)
- [x] Gates: typecheck, lint, full `npm test` (3552 passed, 200 skipped without a local oasdiff; 1 m 31 s on 4 cores)
- [x] Merge path: PR CI before the merge; master CI on the merge commit read after it
