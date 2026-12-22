# Plan: submodules-and-test-clocks

Input: change.md. Complexity: small.

## Goal
1. `listFiles` returns files only.
2. No test in these suites has a wall-clock threshold.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- A command that would outlive the test timeout replaces each threshold; the parallel setup test waits for both sides and the serial one checks their order.

## Progress
- [x] `git ls-tree` with object types; tests rewritten
- [x] Test: 1 fails without the fix
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
