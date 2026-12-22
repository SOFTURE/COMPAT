---
status: archived
roadmap_item: null
---

# Change: client-usage-package-types

Source: issue #178 (review loop). Important (round 3): the "always sent" proof took a type imported from an installed package (`User` of `firebase/auth`) for the generated client's own type of that name, so a value that may be `null` read as always sent and a `breaking` finding turned `safe`.

Scope: `src/layers/client-usage/external-packages.ts` (new), `find-sent-literals.ts`, `read-typescript-client.ts`, `refine.ts`, `client-usage-layer.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with one call site that takes such a type as a parameter.
