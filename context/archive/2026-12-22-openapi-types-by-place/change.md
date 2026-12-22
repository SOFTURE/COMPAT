---
status: archived
roadmap_item: null
---

# Change: openapi-types-by-place

Source: issue #178 (review loop). Important (round 10): a polymorphic response that became a list, a string or a wrapper was lowered to `needs-action`, and a nullable reference that became another type was `safe`.

Scope: `src/layers/openapi` (new `align-specs.ts`, `pair-types.ts`, `read-schemas.ts`, `merge-schemas.ts` and `hierarchies.ts` in place of `align-schemas.ts` and `schema-renames.ts`; `compare-specs.ts`, `oasdiff.ts`), README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced four findings with the real oasdiff. They have one cause: oasdiff takes a schema with an `allOf` or a `oneOf` for one of any type and matches the types of a union by name, and a break it found was lowered because a second run on such schemas was silent.
