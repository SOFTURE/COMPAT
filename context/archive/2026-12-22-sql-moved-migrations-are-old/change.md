---
status: archived
roadmap_item: null
---

# Change: sql-moved-migrations-are-old

Source: issue #178 (review loop). Important (round 12): deployed migrations that only moved to another folder, got another name or were squashed counted as new, so dropping a column (or, for a merged folder, a table) of production was `safe`.

Scope: `src/layers/sql-migrations` (`sources.ts`, `added-columns.ts`, `column-defaults.ts`, `classify.ts`, `sql-migrations-layer.ts`), README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the command line tool on Flyway folders, a merged folder, a squash and an EF script with a new migration id.
