---
status: archived
roadmap_item: null
---

# Change: sql-minor-findings-round-thirteen

Source: issue #178 (review loop). Minor (round 13): a seed `TRUNCATE a, b` counted only for its first table, and the finding of a migration that moved inside its source did not say what to do when production has not run it.

Scope: `src/layers/seed/seed-statements.ts`, `src/layers/sql-migrations/sql-migrations-layer.ts` (one message), README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced both with the command line tool.
