---
status: archived
roadmap_item: null
---

# Change: client-usage-passed-on-files

Source: issue #178 (review loop). Important (round 13): a client that re-exports types, a constant or an HTTP instance (`export type { components } from "./schema"`) failed the `client-usage` layer, and with it the gate, even when the spec had not changed. Minor: requests passed on by an alias, by a workspace package or by an import that the client exports read as `not called`.

Scope: `src/layers/client-usage` (`client-usage-layer.ts`, `module-names.ts`, `read-typescript-client.ts`, `refine.ts`, `refine-rollback.ts`), `src/layers/error-codes/scope.ts`, `src/layers/layer.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the command line tool and the real oasdiff, the old build against the new one.
