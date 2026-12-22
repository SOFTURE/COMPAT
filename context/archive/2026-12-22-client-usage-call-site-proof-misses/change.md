---
status: archived
roadmap_item: null
---

# Change: client-usage-call-site-proof-misses

Source: issue #178 (review loop). Important: the "always sent" proof was given for values the reader could not resolve, so a `breaking` finding turned `safe`.

Scope: `src/layers/client-usage/find-sent-literals.ts`, `read-typescript-client.ts`, `read-zod-types.ts`, `refine.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it by running the readers on a small input.
