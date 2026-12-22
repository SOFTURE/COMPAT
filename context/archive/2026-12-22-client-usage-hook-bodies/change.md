---
status: archived
roadmap_item: null
---

# Change: client-usage-hook-bodies

Source: issue #178 (review loop). Important (round 3): the "always sent" proof looked only at direct calls of the client function, so bodies sent through the generated client's own hook (`useCreatePet` around `createPet`) were not checked and a `breaking` finding turned `safe`.

Scope: `src/layers/client-usage/read-typescript-client.ts`, `src/layers/client-usage/refine.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with a generated client that exports both the function and a hook.
