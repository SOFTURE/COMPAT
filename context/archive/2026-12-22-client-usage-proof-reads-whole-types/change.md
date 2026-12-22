---
status: archived
roadmap_item: null
---

# Change: client-usage-proof-reads-whole-types

Source: issue #178 (review loop). Important (round 2): the "always sent" proof took an indexed access such as `Dto["days"]` for a type that is never `undefined`, and had smaller holes of the same kind.

Scope: `src/layers/client-usage/read-typescript-client.ts`, `read-zod-types.ts`, `find-sent-literals.ts`, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced each case by running the readers on a small input.
