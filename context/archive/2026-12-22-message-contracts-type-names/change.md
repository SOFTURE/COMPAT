---
status: archived
roadmap_item: null
---

# Change: message-contracts-type-names

Source: issue #178 (review loop). Important (round 10): a second base type of the same simple name in another namespace made the reader lose which one a message derives from, so the inherited properties of unchanged messages were reported as removed (`breaking`).

Scope: `src/layers/message-contracts` (the new `resolve-types.ts`, `parse-contracts.ts`, `compare-contracts.ts`, `message-contracts-layer.ts`), README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the command line tool: a revision that only adds `Acme.Contracts.Billing.IntegrationEvent` failed the gate with exit code 1.
