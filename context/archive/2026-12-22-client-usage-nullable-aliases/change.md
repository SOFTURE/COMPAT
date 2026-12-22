---
status: archived
roadmap_item: null
---

# Change: client-usage-nullable-aliases

Source: issue #178 (review loop). Important (round 5): a property typed by an alias that holds `null` (`type Status = ... | null`, as orval writes a nullable enum) read as always sent non-null, so a breaking change became `safe`.

Scope: `src/layers/client-usage/` (`type-values.ts` and `type-shape.ts` new, `refine.ts`, `read-typescript-client.ts`), tests, README.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the real oasdiff: the gate passed on a request property that became not nullable; the rollback view missed the same type.
