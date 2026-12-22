---
status: archived
roadmap_item: null
---

# Change: client-usage-whole-bodies

Source: issue #178 (review loop). Important (round 7): a client that sends a member of its parameter (`body: data.requestBody`) was read as sending the whole parameter, so a path parameter named like a new required body property proved the property and the finding turned `safe`.

Scope: `src/layers/client-usage` (the new `request-body.ts` and `declarations.ts`, `name-uses.ts`, `refine.ts`), README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the command line tool, the real oasdiff and the class form of an openapi-ts client.
