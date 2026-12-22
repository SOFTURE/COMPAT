---
status: archived
roadmap_item: null
---

# Change: openapi-settle-all-of-wrappers

Source: issue #178 (review loop). Important (round 7, two gaps of `openapi-confirm-all-of`): a wrapped reference that changed its nullability was no longer `breaking`, and adding a description to a property that references a DTO with a required property was `breaking`.

Scope: `src/layers/openapi/settle-all-of.ts` (was `confirm-all-of.ts`), `classify.ts`, `openapi-layer.ts`, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced both with the real oasdiff.
