---
status: archived
roadmap_item: null
---

# Change: client-usage-values-up-to-their-end

Source: issue #178 (review loop). Important (round 12): client-usage recognised a type or a value by how it starts and did not look where it ends: `z.infer<typeof order>["pet"]` and `z.infer<typeof pet> | undefined` counted as the schema's type, and in code without semicolons a `return x ? "a" : "b"` proved a variable declared above it. A new required property then turned `safe` although the client may leave it out.

Scope: `src/layers/client-usage` (`declarations.ts`, `find-sent-literals.ts`, `read-zod-types.ts`, `type-values.ts`, `type-shape.ts`, `text-names.ts`), README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the command line tool and the real oasdiff, the old build against the new one.
