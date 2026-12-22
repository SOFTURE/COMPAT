---
status: archived
roadmap_item: null
---

# Change: seed-tsql-common-table-expressions

Source: issue #178 (review loop). Important (round 12): a changed common table expression before a T-SQL `MERGE`, `INSERT`, `UPDATE` or `DELETE` on a line of its own gave no finding, although the deploy overwrote or deleted rows of production.

Scope: `src/layers/seed/seed-statements.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the command line tool and the usual `;with cte_data (...) as (select * from (values ...)) merge ...` layout.
