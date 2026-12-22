---
status: archived
roadmap_item: null
---

# Change: sql-base-migrations-missing

Source: issue #178 (review loop). Important (round 4): when the base held no migration of a source (its EF script committed first in this release, or the folder moved), every drop, rename or type change of a production table was `safe`, because the same migrations also create the table.

Scope: `src/layers/sql-migrations`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced both cases with the built CLI; the gate passed.
