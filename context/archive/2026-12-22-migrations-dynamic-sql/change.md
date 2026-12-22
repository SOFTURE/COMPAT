---
status: archived
roadmap_item: null
---

# Change: migrations-dynamic-sql

Source: issue #178 (review loop). Important: sql-migrations gave no finding for dynamic SQL it could not unwrap (`sp_executesql`, `EXECUTE format(...)`, concatenation, `EXEC(@sql)`), for the first statement of a loop, and for statements nested deeper than three levels.

Scope: new `src/sql/dynamic-sql.ts` (moved from the seed layer), `src/layers/sql-migrations/rules.ts`, `classify.ts`, `src/layers/seed/seed-statements.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced every case; the seed layer already read these forms, so its reader is shared.
