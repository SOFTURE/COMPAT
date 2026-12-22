---
status: archived
roadmap_item: null
---

# Change: openapi-yaml-nullable

Source: issue #178 (review loop). Important (round 11): a YAML spec moved from OpenAPI 3.0 to 3.1 was `breaking` when it still allowed `null` beside a reference, and passed when it no longer did.

Scope: `src/layers/openapi` (`compare-specs.ts`, `oasdiff.ts`), tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced both directions; `oasdiff upgrade` drops `nullable` beside `allOf` and `oneOf`, and so does the written comparison across versions.
