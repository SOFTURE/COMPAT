# Plan: ef-appended-sql-block

Input: change.md. Complexity: small.

## Goal
1. A guarded SQL Server block ends at the first `GO` line after its guard, so an appended block is reported as outside the guards.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- EF Core writes `END;` and `GO` after every guarded block, so the `GO` line is a safe bound; without one the old bound stays.
- A `GO` line inside a string does not count; the batch splitter and the EF reader share that check.

## Progress
- [x] Block bounded by the first `GO` line that is code
- [x] Tests: the appended block (fails without the fix) and a `GO` line inside a string (pins the bound)
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
