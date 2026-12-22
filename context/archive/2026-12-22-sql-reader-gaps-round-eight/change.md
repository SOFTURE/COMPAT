---
status: archived
roadmap_item: null
---

# Change: sql-reader-gaps-round-eight

Source: issue #178 (review loop). Minor findings of round 8 in the SQL layers: statements hidden by dynamic SQL or a helper routine, a slow seed `MERGE`, and wrong texts for temp tables.

Scope: `src/sql`, `src/layers/sql-migrations`, `src/layers/seed`, `README.md`, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced each one with the classifiers.
