---
status: archived
roadmap_item: null
---

# Change: preconditions-empty-max

Source: issue #178 (review loop). Important: a preconditions command whose query failed printed an empty max, which was read as an empty production table and could turn an explicit-id insert `safe`. The README's own script behaved that way.

Scope: `src/layers/sql-migrations/preconditions.ts`, the README script and its description, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the README script and an unreachable database.
