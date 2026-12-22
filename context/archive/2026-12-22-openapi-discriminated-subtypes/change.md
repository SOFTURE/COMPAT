---
status: archived
roadmap_item: null
---

# Change: openapi-discriminated-subtypes

Source: issue #178 (review loop). Important (round 8): a breaking change in a derived type that the spec names only in `discriminator.mapping`, the way .NET generators write inheritance, gave no finding.

Scope: new `src/layers/openapi/compare-subtypes.ts`, `openapi-layer.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with an NSwag-style spec and the real oasdiff, which follows `oneOf` but not a mapping.
