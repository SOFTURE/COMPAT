---
status: archived
roadmap_item: null
---

# Change: client-usage-returned-paths

Source: issue #178 (review loop). Important (round 5): a client whose functions take their URL from a helper (`getCreatePetUrl()` of an orval fetch client, `getListPetsQueryKey` of its hooks) read as calling every operation with every method, so a break no client meets failed the gate.

Scope: `src/layers/client-usage/` (`read-typescript-client.ts`, `refine.ts`, `client-usage-layer.ts`), tests, README.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the real oasdiff: the removal of an operation the sources never call stayed `breaking`; the axios form of the same client was `safe`.
