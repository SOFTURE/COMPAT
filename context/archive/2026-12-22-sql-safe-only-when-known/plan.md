# Plan: sql-safe-only-when-known

Input: change.md. Complexity: small.

## Goal
1. A change of an added column is safe only while the reader knows whether the column still has a default; a default that EF Core looks up by the column's name and drops makes the column `add-required-column`.
2. The other downgrades hold only for a name that surely means the new object: not for a name that dynamic SQL builds, an object the base's migrations left behind, or an older table that takes the former name of a new one.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- A constraint drop that does not say whose constraint it is (`EXEC(@sql)`, a `DF__...` name, a lookup by table only) keeps the class of later changes of the required columns the release adds; the column's own `add-column` stays safe.
- A lookup by another column's name ties the drop to that column, so the drops EF Core writes before every change of a column give no false alarm.
- `SET DEFAULT NULL` and `DROP EXPRESSION` count as a dropped default.
- A table moved to another schema is followed to its new name.
- A sequence counts as moved past explicit ids only when the last reset after the insert moves it there.
- Left: a stored procedure of the consumer that drops a default is not followed.

## Progress
- [x] Drops of unknown constraints and T-SQL variables followed
- [x] Objects of the base's migrations, names from dynamic SQL and renamed or moved tables
- [x] README
- [x] Tests: 27, of which 18 fail without the fix and 9 pin what stays safe
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
