---
status: archived
roadmap_item: null
---

# Change: client-usage-colon-parameters

Source: issue #178 (review loop). Important (round 3): a path parameter written with a colon (`/api/pets/:petId`, as Zodios and ts-rest write it) was read as a literal segment, so a called operation read as "not called" and its finding turned `safe`.

Scope: `src/layers/client-usage/paths.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the output of a common client generator.
