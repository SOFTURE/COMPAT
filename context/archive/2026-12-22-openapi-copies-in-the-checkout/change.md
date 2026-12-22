---
status: archived
roadmap_item: null
---

# Change: openapi-copies-in-the-checkout

Source: issue #178 (review loop). Important (round 10): the temporary copies of the specs, which the openapi layer writes into the checkout of a ref, followed a link that the ref holds under their name.

Scope: `src/layers/openapi` (`compare-specs.ts`, `safe-path.ts`), tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the command line tool. A search of `src` for file writes and reads found one more place of the same kind: the `output` of a `command` source.
