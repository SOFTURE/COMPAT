---
status: archived
roadmap_item: null
---

# Change: sql-guarded-explicit-ids

Source: issue #178 (review loop). Important (round 4): with a `preconditions` command, `INSERT ... ON CONFLICT (id) DO UPDATE` and an insert under `IF NOT EXISTS (...)` were a breaking collision whenever production had a higher id.

Scope: `src/layers/sql-migrations`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the built CLI for Postgres and T-SQL.
