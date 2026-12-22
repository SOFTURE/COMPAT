---
status: archived
roadmap_item: null
---

# Change: client-usage-changed-bodies

Source: issue #178 (review loop). Important (round 4): a wrapper that deletes an empty member of the body it is given (`if (!body.phone) delete body.phone`) still read as always sent.

Scope: `src/layers/client-usage/name-uses.ts` (new), `find-sent-literals.ts`, `read-typescript-client.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with a wrapper function and with a `mutationFn`.
