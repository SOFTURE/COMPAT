---
status: archived
roadmap_item: null
---

# Change: seed-linear-time

Source: issue #178 (review loop). Important: the seed layer read a long `VALUES` list in quadratic time (minutes for a 50,000-row dictionary), overflowed the stack on a long T-SQL seed without semicolons, and three tests asserted wall-clock times.

Scope: `src/layers/seed/seed-statements.ts`, tests of the seed, sql and sql-migrations layers.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review measured it: 2,000 rows 0.44 s, 16,000 rows 28 s; 6,000 T-SQL statements without `;` end in a stack overflow.
