---
status: archived
roadmap_item: null
---

# Change: sp-rename-without-exec

Source: issue #178 (review loop). Important (round 2): `sp_rename` written without `EXEC`, which T-SQL allows for the first statement of a batch, gave no finding.

Scope: `src/layers/sql-migrations/rules.ts`, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it; the pattern required `EXEC`.
