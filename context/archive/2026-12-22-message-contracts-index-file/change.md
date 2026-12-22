---
status: archived
roadmap_item: null
---

# Change: message-contracts-index-file

Source: issue #178 (review loop). Quality (round 10): `compare-contracts.ts` had grown past 800 lines and did two jobs, building the index of one ref and comparing two of them.

Scope: `src/layers/message-contracts` (the new `build-contract-index.ts`), imports of its tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the module is not on the list of accepted large modules in `AGENTS.md`, and the two jobs share only two helpers.
