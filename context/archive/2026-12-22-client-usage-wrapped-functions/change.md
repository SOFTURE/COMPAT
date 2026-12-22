---
status: archived
roadmap_item: null
---

# Change: client-usage-wrapped-functions

Source: issue #178 (review loop). Important: an operation used only through a wrapper inside the generated client (`useCreatePet` around `createPet`) read as "not called", so its finding turned `safe`.

Scope: `src/layers/client-usage/read-typescript-client.ts`, `refine.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it by running the readers on a small input.
