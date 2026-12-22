# Plan: sql-guarded-explicit-ids

Input: change.md. Complexity: small.

## Goal
1. An insert that skips or updates a row with its id stays `needs-action` when production may have the row.
2. An insert whose guard does not cover the id stays `breaking`.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- `ON CONFLICT` counts without a column list or with the id column in it; one on another column does not stop a collision on the id.
- An `IF NOT EXISTS` check counts for a table when it has no `WHERE` or looks for one of the inserted ids, so no block structure is tracked.
- Inserts merged into one finding count as guarded only when each of them is.

## Progress
- [x] Guards of an insert (`insert-guards.ts`)
- [x] README
- [x] Tests: 5 fail without the fix, 6 more keep the unguarded forms breaking
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
