# Plan: sql-unjudged-alter-table-actions

Input: change.md. Complexity: small.

## Goal
1. A NOT NULL constraint of Postgres 18, named or not, is `set-not-null` on its column.
2. An `ALTER TABLE` action that no rule judges is reported unless it is known to be harmless.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Lists of harmless actions per dialect replace the silent end of the rule table, so an action that nobody thought of is `unreadable-sql` (`needs-action`), never `breaking`.
- Reported now: row level security switched on or forced, `NO INHERIT`, a constraint that becomes `ENFORCED`, `GENERATED ALWAYS`, `SET EXPRESSION`, `SWITCH`, `ADD MASKED`; `DROP EXPRESSION` and `SET DEFAULT NULL` are `drop-default`; an index in the list of a T-SQL `ADD` is an index, not a column.
- T-SQL `CHECK CONSTRAINT` stays silent, although it can enable a disabled constraint: SQL Server tools write it after every constraint they add.
- In Postgres every action has its own verb, so `DROP COLUMN a, VALIDATE CONSTRAINT c` no longer drops a column `VALIDATE`.
- An action that only the database knows stays unreadable dynamic SQL as a whole, so it still counts as a possible drop of a default.

## Progress
- [x] Rule for the constraint, lists of harmless actions
- [x] Tests: 26 fail without the fix; a table of 49 harmless actions pins that they stay without a finding
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
