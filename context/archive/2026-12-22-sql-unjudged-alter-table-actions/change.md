---
status: archived
roadmap_item: null
---

# Change: sql-unjudged-alter-table-actions

Source: issue #178 (review loop). Important (round 10): `ALTER TABLE users ADD CONSTRAINT c NOT NULL email NOT VALID` (Postgres 18) gave no finding, so the default gate passed a change that old builds fail on; other `ALTER TABLE` actions without a rule were silent too.

Scope: `src/layers/sql-migrations/rules.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the command line tool: `no-findings`, exit 0; the unnamed form was a `safe` new column called `NOT`.
