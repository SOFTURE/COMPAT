---
status: archived
roadmap_item: null
---

# Change: sql-objects-new-in-the-release

Source: issue #178 (review loop). Important (round 5): dropping a function, view, procedure, type or schema that the same new migrations created was `drop-object` (`breaking`), so a data migration with a helper function failed the gate.

Scope: `src/layers/sql-migrations/classify.ts`, `rules.ts` and the new `function-signatures.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it through the CLI; a rename of such an object was already recognised, a drop was not.
