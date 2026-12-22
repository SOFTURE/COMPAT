---
status: archived
roadmap_item: null
---

# Change: postgres-psql-scripts

Source: issue #178 (review loop). Important (round 2): psql commands (`\set ON_ERROR_STOP on`) and the inline data of `COPY ... FROM stdin` hid the statements after them in a Postgres migration.

Scope: `src/sql/statements.ts`, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with scripts written for `psql -f`.
