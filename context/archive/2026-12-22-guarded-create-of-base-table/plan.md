# Plan: guarded-create-of-base-table

Input: change.md. Complexity: small.

## Goal
1. A table that the base's migrations leave behind is never new, however its creation is guarded.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The base's tables no longer include those a base migration drops or renames, so a table created anew keeps its safe findings.
- The base's folder migrations are read in run order, because a drop and a create now depend on it.

## Progress
- [x] Condition, base tables, run order
- [x] Tests: 4, all fail without the fix
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
