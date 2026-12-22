# Plan: sql-reader-gaps-round-three

Input: change.md. Complexity: small.

## Goal
1. A `DO` body starts at its `BEGIN`, not at the word in a comment; statements on the line of `ELSE`, `WHILE` or `BEGIN TRANSACTION` and common table expressions that change rows are read.
2. No false finding for a nullable column with `IS NOT NULL` in a check, for `UPDATE STATISTICS` and for `tempdb..#x`; a T-SQL column named `Period` is read.
3. Renamed views, functions, procedures, types, domains and schemas and dropped domains and synonyms are `drop-object`; `DROP IDENTITY` is `drop-default`; `DROP EXTENSION`, `DETACH PARTITION` and a renamed sequence are `unreadable-sql`.
4. A commented-out enum does not fail the layer while the enum is declared elsewhere.
5. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- A rename whose old name a later statement gives back is `object-redefined`; renaming an object the same migrations create gives no finding.
- A commented-out enum declared nowhere else still fails, because the scanner may have lost it.
- Left: `DROP TABLE IF EXISTS x; CREATE TABLE x` stays breaking, because the base does not prove that production lacks the table.

## Progress
- [x] Code changes
- [x] Tests: 29, of which 23 fail without the fix and 6 pin what stays as it was
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
