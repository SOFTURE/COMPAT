---
status: archived
roadmap_item: null
---

# Change: sql-reader-gaps-round-nine

Source: issue #178 (review loop). Review round 9: five small gaps of the SQL readers: `SELECT ... INTO` after a T-SQL header line, an added column whose definition is unknown, writers whose files match nothing, escaped quotes in Postgres `E'...'` strings of a seed, and function bodies given as a plain string.

Scope: `src/sql/statements.ts`, `src/layers/sql-migrations/rules.ts`, `src/layers/sql-migrations/base-evidence.ts`, `src/layers/sql-migrations/helper-routines.ts`, `src/layers/seed/seed-statements.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced each one with a script.
