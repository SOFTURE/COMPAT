---
status: archived
roadmap_item: null
---

# Change: client-usage-passed-on-hidden-requests

Source: issue #178 (review loop). Important (round 15): a file that the client passes on (`export * from "./pets"`) with a request that shows no path (`PETS + "/" + id`) kept no class, so the removal of the operation turned `safe`.

Scope: `src/layers/client-usage` (`read-typescript-client.ts`, `possible-paths.ts`, `client-usage-layer.ts`, `refine.ts`), README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the command line tool; an unread URL became an operation named after its text, `* /`, which matches nothing.
