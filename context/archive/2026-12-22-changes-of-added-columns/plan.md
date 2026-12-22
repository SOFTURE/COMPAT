# Plan: changes-of-added-columns

Input: change.md. Complexity: small.

## Goal
1. `drop-column`, `rename-column`, `change-column-type` and `alter-column` on such a column are safe.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The class stays when the column may be older: `IF NOT EXISTS`, a Postgres `DO` block, a T-SQL condition that names the column, or a name an older column had.
- `set-not-null`, and an `alter-column` that adds NOT NULL, stay breaking.
- A required column added in two steps stays breaking.

## Progress
- [x] Added columns followed through renames of the column and its table
- [x] Tests: 8, of which 3 fail without the fix and 5 pin what keeps its class
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
