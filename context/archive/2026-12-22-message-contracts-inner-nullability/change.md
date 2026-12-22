---
status: archived
roadmap_item: null
---

# Change: message-contracts-inner-nullability

Source: issue #178 (review loop). Important (round 3): a nullable annotation added to a reference type inside a generic or an array (`Dictionary<string, object>` to `Dictionary<string, object?>`) was reported as `message-property-type-changed`, which is `breaking` and failed the default gate.

Scope: `src/layers/message-contracts/compare-contracts.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with one property of a message contract.
