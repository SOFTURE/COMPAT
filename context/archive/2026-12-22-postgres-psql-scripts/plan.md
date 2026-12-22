# Plan: postgres-psql-scripts

Input: change.md. Complexity: small.

## Goal
1. A psql command line and `COPY` data are not SQL: the statements around them are read as usual.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Both are masked like comments, so offsets and lines stay true.
- `COPY` data without its closing `\.` line is left as it was: the script is not one psql accepts.

## Progress
- [x] Scanner
- [x] Tests: 2, both fail without the fix
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
