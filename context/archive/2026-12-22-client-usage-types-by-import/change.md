---
status: archived
roadmap_item: null
---

# Change: client-usage-types-by-import

Source: issue #178 (review loop). Important (round 4): a type the app declares in a file outside `sources` was taken for the generated client's type of the same name, so an optional property read as always sent.

Scope: `src/layers/client-usage/module-names.ts` (replaces `external-packages.ts`), `find-sent-literals.ts`, `read-zod-types.ts`, `refine.ts`, `client-usage-layer.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with a type imported from `@/types/address`.
