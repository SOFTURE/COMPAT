---
status: archived
roadmap_item: null
---

# Change: required-column-in-two-steps

Source: issue #178 (review loop). Important (round 3): a column added NOT NULL with a default that a later statement drops was a safe `add-column`, although inserts by old builds fail.

Scope: `src/layers/sql-migrations` (new `column-defaults.ts` and `added-columns.ts`), README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it for Postgres and SQL Server.
