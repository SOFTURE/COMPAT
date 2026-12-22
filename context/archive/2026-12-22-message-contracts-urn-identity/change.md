---
status: archived
roadmap_item: null
---

# Change: message-contracts-urn-identity

Source: issue #178 (review loop). Important (round 12): a type that moved with `[MessageUrn("Acme.Orders:Placed")]`, which keeps its URN, failed the default gate as `message-renamed`, because the attribute was compared with `Acme.Orders.Placed`; `[EntityName]` with the default exchange name was `breaking` too, and `useDefaultPrefix` failed the layer.

Scope: `src/layers/message-contracts` (`build-contract-index.ts`, `parse-contracts.ts`, `compare-contracts.ts`), README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the command line tool and the real oasdiff, the old build against the new one. The URN and exchange formats come from the knowledge of MassTransit, which was not run.
