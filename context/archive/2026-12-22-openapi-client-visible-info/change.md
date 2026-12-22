---
status: archived
roadmap_item: null
---

# Change: openapi-client-visible-info

Source: issue #178 (review loop). Important (round 3): the removal of a deprecated operation and a new security requirement were `safe`, although a client that still calls it fails.

Scope: `src/layers/openapi/classify.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the built CLI.
