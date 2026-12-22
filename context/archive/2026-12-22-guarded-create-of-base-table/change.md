---
status: archived
roadmap_item: null
---

# Change: guarded-create-of-base-table

Source: issue #178 (review loop). Important (round 3): a `CREATE TABLE` behind a T-SQL `IF` or in a `DO` block made later breaking changes of an existing table safe.

Scope: `src/layers/sql-migrations`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it through the layer.
