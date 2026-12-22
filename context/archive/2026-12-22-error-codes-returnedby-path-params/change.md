---
status: archived
roadmap_item: null
---

# Change: error-codes-returnedby-path-params

Source: issue #178 (review loop). Important: `returnedBy.operations` with a path parameter, or for a client that prefixes its paths differently, never matched, so the code turned `safe`.

Scope: `src/layers/error-codes/scope.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it by running the readers on a small input.
