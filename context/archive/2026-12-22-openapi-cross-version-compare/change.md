---
status: archived
roadmap_item: null
---

# Change: openapi-cross-version-compare

Source: issue #178 (review loop). Important (round 3): moving a spec from OpenAPI 3.0 to 3.1 reported every nullable request property as breaking.

Scope: `src/layers/openapi/oasdiff.ts`, `openapi-layer.ts`, `spec-document.ts`, `spec-source.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the built CLI.
