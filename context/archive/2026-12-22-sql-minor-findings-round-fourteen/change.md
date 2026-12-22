---
status: archived
roadmap_item: null
---

# Change: sql-minor-findings-round-fourteen

Source: issue #178 (review loop). Minor (round 14): a migration that moved into the source counted as code that writes its table, a view replaced by a materialized view of the same name was a `drop-object`, and a column that may be older became new when a later migration renamed it.

Scope: `src/layers/sql-migrations` (`sql-migrations-layer.ts`, `classify.ts`, `added-columns.ts`), tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced all three with the command line tool on small repositories.
