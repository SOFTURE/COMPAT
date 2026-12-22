# Plan: sql-objects-new-in-the-release

Input: change.md. Complexity: small.

## Goal
1. Changing, renaming or dropping an object that the new migrations create with a plain `CREATE` gives no finding.
2. An object that may be older keeps its finding: `CREATE OR REPLACE`, a `CREATE` behind a condition or an exception handler, a name that an older object had, another overload of a new Postgres function.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Postgres functions, procedures and aggregates are told apart by their argument types; types that cannot be matched keep the drop `breaking`.
- T-SQL `#temp` procedures and objects in the Postgres schema `pg_temp` give no finding, like temp tables.
- The text of a T-SQL `EXEC` counts as unconditional unless an earlier condition names the object.

## Progress
- [x] Walk and signatures
- [x] README
- [x] Tests: 16, of which 10 fail without the fix and 6 pin what stays breaking
- [x] Gates: typecheck, lint, test; language scan of the diff (no hits)
