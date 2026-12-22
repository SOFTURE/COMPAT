---
status: archived
roadmap_item: null
---

# Change: sql-reader-gaps-round-eleven

Source: issue #178 (review loop). Minor (round 11): labelled PL/pgSQL loops, a `CASE` in an `IF` condition, `ALTER FOREIGN TABLE` and a moved sequence gave no finding, a column named `Exclude` was read as a constraint, `DEFAULT` as an explicit id, and the pattern that `init` writes missed enum names beyond ASCII.

Scope: `src/layers/sql-migrations/rules.ts`, `src/sql/dynamic-sql.ts`, `src/commands/init.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced each one.
