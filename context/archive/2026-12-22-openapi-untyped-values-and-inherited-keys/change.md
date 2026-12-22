---
status: archived
roadmap_item: null
---

# Change: openapi-untyped-values-and-inherited-keys

Source: issue #178 (review loop). Minor (round 13): a number or a flag listed without a type was not the same as the typed one, a map written as `additionalProperties: true` was read as one without `null` in two 3.0 specs, and a union without a discriminator did not take the keys of the base type of its types.

Scope: `src/layers/openapi` (`merge-schemas.ts`, `pair-types.ts`, `read-schemas.ts`, `hierarchies.ts`), README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced each case with the command line tool and the real oasdiff.
