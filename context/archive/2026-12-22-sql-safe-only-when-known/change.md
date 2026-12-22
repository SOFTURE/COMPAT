---
status: archived
roadmap_item: null
---

# Change: sql-safe-only-when-known

Source: issue #178 (review loop). Important (round 6): a T-SQL column added as NOT NULL passed as safe when EF Core dropped its default in a later migration of the release, so inserts by old builds failed.

Scope: `src/layers/sql-migrations` (new `variable-lookups.ts` and `object-list.ts`), `src/sql/dynamic-sql.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the script of two EF Core migrations; before the change that made later changes of added columns safe, the same script was breaking.
