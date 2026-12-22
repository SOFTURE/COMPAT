---
status: archived
roadmap_item: null
---

# Change: client-usage-property-path-steps

Source: issue #178 (review loop). Important (round 7): oasdiff writes the items of an array as an `items` segment, and the reader took it for a property called `items`, so `sections/items/name` was proven by the name of another type and the finding turned `safe`.

Scope: `src/layers/client-usage` (`refine.ts`, `type-shape.ts`, `find-sent-literals.ts`), README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: every segment form of oasdiff 1.33 was produced with small specs of OpenAPI 3.0 and 3.1.
