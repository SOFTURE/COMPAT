---
status: archived
roadmap_item: null
---

# Change: sql-flyway-minor-versions

Source: issue #178 (review loop). Important (round 6): Flyway and Evolve minor versions (`V2.1__b.sql`, `V2_1__b.sql`) were read before their major version, so changes of a table new in the release were breaking and a redefined view gave no finding.

Scope: `src/layers/sql-migrations/sources.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced both with a folder source; `.` and `_` sort before `__`.
