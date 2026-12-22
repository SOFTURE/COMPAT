---
status: archived
roadmap_item: null
---

# Change: postgres-psql-send-commands

Source: issue #178 (review loop). Review round 9: the psql commands `\g`, `\gx`, `\gset` and `\gexec` end a query without a `;`, but the reader took the next statement of a Postgres script for a part of that query, so it gave no finding.

Scope: `src/sql/statements.ts`, `src/sql/dynamic-sql.ts`, `src/layers/sql-migrations/rules.ts`, `src/layers/sql-migrations/classify.ts`, `src/layers/seed/seed-statements.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it through the command line: a `DROP COLUMN` after `SELECT 'CREATE ROLE app' ... \gexec` passed the gate.
