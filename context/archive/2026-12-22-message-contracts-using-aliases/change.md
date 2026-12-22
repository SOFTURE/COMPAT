---
status: archived
roadmap_item: null
---

# Change: message-contracts-using-aliases

Source: issue #178 (review loop). Important (round 11): a C# `using` alias under a name of its own was never resolved, so introducing one (`using ShippingAddress = Acme.Shipping.Address;`) was a breaking type change, and pointing one at another type was no change at all.

Scope: `src/layers/message-contracts` (`resolve-types.ts`, `parse-contracts.ts`, `build-contract-index.ts`, `compare-contracts.ts`), README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the command line tool. The resolver looked for a declared type of the written name before it walked the scopes, so it only reached an alias that has the name of some declared type; the one test had that shape.
