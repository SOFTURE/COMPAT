# Plan: sql-flyway-minor-versions

Input: change.md. Complexity: small.

## Goal
1. Files with a Flyway or Evolve name are read by version, whatever folder they are in, and repeatable migrations (`R__`) last.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- A missing version part counts as 0, as in Flyway.
- Every other file name keeps the order by path, and comes before versioned files in a folder that mixes both.

## Progress
- [x] Order by version
- [x] README
- [x] Tests: 3, all fail without the fix
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
