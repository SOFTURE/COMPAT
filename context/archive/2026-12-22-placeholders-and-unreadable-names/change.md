---
status: archived
roadmap_item: null
---

# Change: placeholders-and-unreadable-names

Source: issue #178 (review loop). Important (round 3): names with migration tool placeholders (`${schema}.users`, `$schema$.users`) matched no rule, so dropped tables and columns gave no finding.

Scope: `src/sql/identifiers.ts`, `src/sql/statements.ts`, `src/layers/sql-migrations`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it through the layer.
