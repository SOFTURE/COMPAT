---
status: archived
roadmap_item: null
---

# Change: skip-down-sections

Source: issue #178 (review loop). Important (round 3): the down section of a dbmate or goose migration was read as part of the deploy, so every added column was also reported as dropped.

Scope: `src/layers/sql-migrations` (new `down-sections.ts`), README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it through the layer.
