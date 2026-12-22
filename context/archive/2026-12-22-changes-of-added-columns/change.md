---
status: archived
roadmap_item: null
---

# Change: changes-of-added-columns

Source: issue #178 (review loop). Important (round 3): dropping, renaming or changing the type of a column that the same release adds was breaking, although no old build knows it.

Scope: `src/layers/sql-migrations`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with two drizzle migrations.
