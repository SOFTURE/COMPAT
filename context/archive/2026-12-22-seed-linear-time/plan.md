# Plan: seed-linear-time

Input: change.md. Complexity: small.

## Goal
1. Reading a seed is linear in its size and does not recurse per statement.
2. No test compares elapsed time with a threshold for these readers.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The performance tests use a size at which a quadratic reader runs past the test timeout while a linear one takes about a second, so a slow runner cannot fail them.

## Progress
- [x] One line index per statement, a loop over T-SQL pieces, the `IF` condition scanned from its start only
- [x] Tests: 50,000 rows (0.4 s; without the fix it does not finish in 100 s) and 2 tests with 20,000 T-SQL statements (without the fix: stack overflow); 2 threshold tests rewritten
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
