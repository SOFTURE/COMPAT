---
status: archived
roadmap_item: null
---

# Change: openapi-confirm-all-of

Source: issue #178 (review loop). Important (round 6, a regression of `openapi-breaking-in-all-of`): moving a property to a base class, renaming a base class or wrapping a reference in an `allOf` was `breaking`, although nothing changes for a client.

Scope: new `src/layers/openapi/confirm-all-of.ts`, `classify.ts`, `oasdiff.ts`, `openapi-layer.ts`, `src/report/markdown.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced seven such refactorings with the real oasdiff.
