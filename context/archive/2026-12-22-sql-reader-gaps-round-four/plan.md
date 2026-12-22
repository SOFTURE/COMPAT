# Plan: sql-reader-gaps-round-four

Input: change.md. Complexity: small.

## Goal
1. A seed that empties its table first (`TRUNCATE`, `DELETE` without `WHERE`) reports rows it no longer has as `row-deleted` and changed rows as `row-changed`.
2. `INSERT ... ON CONFLICT ... DO UPDATE` in a migration is `update-data`; T-SQL `DROP <name>` without `COLUMN` is a constraint; a multi-line `GRANT` gives no finding; `DROP TYPE status_old` after the rename that made the name gives no finding.
3. An enum whose base file was outside `sources` and is gone from the revision is compared, not `enum-added`.
4. The README says that several T-SQL statements on one line without `;` are not all read.

## Decisions (auto)
- A seed that empties its table is treated like an upsert, whatever guards its inserts: that also lets `persisted-enums` match its new rows.
- A name counts as unused only when a rename made it and no older object had it, so an object that takes an old name keeps its findings.
- A base enum outside `sources` counts only when its file is gone from the revision; with several candidates the one with the same file name is used, otherwise a note names them.
- Left: only the first table of a `TRUNCATE a, b` in a seed is read, as before.

## Progress
- [x] Code changes
- [x] README
- [x] Tests: added for each item, checked to fail without the fix
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
