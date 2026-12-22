---
status: archived
roadmap_item: null
---

# Change: client-usage-names-for-helpers

Source: issue #178 (review loop). Minor (round 14): a relative path of one word that a client gives to its own helper (`send("pets")`, which requests `BASE + path`) was not seen, so a removed operation that it calls turned `safe`.

Scope: `src/layers/client-usage` (`read-typescript-client.ts`, `refine.ts`, `refine-rollback.ts`, `client-usage-layer.ts`), README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: found while the forms of built paths were fixed; the reader knew the request in the helper and the literal in the call, but did not connect them.
