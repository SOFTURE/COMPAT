---
status: archived
roadmap_item: null
---

# Change: sql-ef-snake-case-history

Source: issue #178 (review loop). Important (round 4): the layer failed on the EF Core script of a project with a snake_case naming convention, whose guards read `migration_id` instead of `MigrationId`.

Scope: `src/layers/sql-migrations/ef-script.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced the parser error; the column names of the convention are known, but no script was generated here, because .NET is not installed.
