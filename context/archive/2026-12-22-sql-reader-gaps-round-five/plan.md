# Plan: sql-reader-gaps-round-five

Input: change.md. Complexity: small.

## Goal
1. `SELECT ... INTO` creates a table; `ON DELETE SET DEFAULT` is not a default; Postgres `ARRAY[a, b]` is one value; every branch of a PL/pgSQL `CASE` is read; a renamed column of a T-SQL table with a space in its name finds its table.
2. Moving a view, type or function to another schema and dropping an aggregate, routine or foreign table are `drop-object`; a renamed view column and a changed type attribute are `unreadable-sql`.
3. A seed row whose guard looks for a value that no base row has is `row-added`; rows of a T-SQL table variable get a message of their own.
4. An enum in a UTF-16 file is found.
5. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- `WHEN <name> THEN` is read as an exception handler, not as a `CASE` branch, because the two look alike.
- In PL/pgSQL `SELECT ... INTO` fills a variable, so it creates a table only at the top level.
- A new table that takes the name of an older one is no longer new: `SELECT ... INTO` copies made that case more common.

## Progress
- [x] Code changes
- [x] README
- [x] Tests: added for each item, checked to fail without the fix
- [x] Gates: typecheck, lint, test; language scan of the diff (no hits)
