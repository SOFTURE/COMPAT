---
status: archived
roadmap_item: null
---

# Change: client-usage-enum-branch-casts

Source: issue #178 (review loop). Important: an index access or comparison with a TypeScript cast was not seen as a branch on an enum, so `enum-member-exposed-added` turned `safe`.

Scope: `src/layers/client-usage/find-enum-branches.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it by running the readers on a small input.
