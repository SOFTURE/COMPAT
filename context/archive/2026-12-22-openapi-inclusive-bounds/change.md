---
status: archived
roadmap_item: null
---

# Change: openapi-inclusive-bounds

Source: issue #178 (review loop). Important (round 11): `minimum: 0, exclusiveMinimum: true` that became `minimum: 0`, a wider range, was reported as `breaking` in OpenAPI 3.0 specs.

Scope: `src/layers/openapi` (`merge-schemas.ts`, `pair-types.ts`, `read-schemas.ts`, `compare-specs.ts`), tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the real oasdiff, which rates the written specs as safe.
