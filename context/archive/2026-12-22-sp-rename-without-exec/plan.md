# Plan: sp-rename-without-exec

Input: change.md. Complexity: small.

## Goal
1. `sp_rename` is a `rename-table` or `rename-column` with or without `EXEC`.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Only the prefix became optional; everything else about the pattern stays.

## Progress
- [x] Pattern
- [x] Tests: 2 rule cases, both fail without the fix
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
