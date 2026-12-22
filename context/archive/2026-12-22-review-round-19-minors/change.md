---
status: archived
roadmap_item: null
---

# Change: review-round-19-minors

Source: issue #178 (review loop). Minor (round 19): a contracts project merged into one that stays counted as new without a word; a client module read in the callback of `import(...).then(...)` counted as handed on; the layer wrote the simple name of a type in two ways.

Scope: `src/layers/message-contracts` (`moved-contracts.ts`, the layer), `src/layers/client-usage/object-uses.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced each with the built package.
