---
status: archived
roadmap_item: null
---

# Change: tsql-without-semicolons

Source: issue #178 (review loop). Important: T-SQL migrations without semicolons lost every statement after the first of a batch, so breaking statements were not reported.

Scope: `src/sql/statements.ts`, `src/layers/sql-migrations/classify.ts`, `rules.ts`, `src/layers/seed/seed-statements.ts` and tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it; the seed layer already had the line-start splitter that sql-migrations lacked.
