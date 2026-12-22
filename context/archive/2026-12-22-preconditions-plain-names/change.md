---
status: archived
roadmap_item: null
---

# Change: preconditions-plain-names

Source: issue #178 (review loop). Important (security hardening): table names from the revision are passed to the consumer's preconditions command, which queries production with them.

Scope: `src/layers/sql-migrations/preconditions.ts`, the README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: found and checked by the review; details stay out of public text.
