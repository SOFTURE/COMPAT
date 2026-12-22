---
status: archived
roadmap_item: null
---

# Change: client-usage-objects-of-functions

Source: issue #178 (review loop). Important (round 17): a client function that an object holds under its own name (`return { listPets, createPet }` of an orval axios client, `petApi = { listPets, createPet }`) always counted as called, so the removal of an endpoint that no source names stayed `breaking`.

Scope: `src/layers/client-usage` (the new `object-uses.ts`, `declarations.ts`, `module-names.ts`, `read-typescript-client.ts`, `refine.ts`), README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the command line tool and the real oasdiff in a repository with every layer.
