---
status: archived
roadmap_item: null
---

# Change: openapi-breaking-in-all-of

Source: issue #178 (review loop). Important (round 5): a breaking change inside an `allOf` (inherited DTOs, wrapped references) was `needs-action`, so the default gate passed.

Scope: `src/layers/openapi/classify.ts`, `oasdiff.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the real oasdiff, which lowers every such change to a warning and says so in `disclaimers`.
