---
status: archived
roadmap_item: null
---

# Change: client-usage-round-five-minors

Source: issue #178 (review loop). Minor findings (round 5): a constant in the middle of a client path, the root path, a spread in front of the body and branches in Vue or Angular templates were read wrongly.

Scope: `src/layers/client-usage/`, `src/layers/error-codes/scope.ts`, `src/layers/layer.ts`, tests, README.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced each of them with small sources.
