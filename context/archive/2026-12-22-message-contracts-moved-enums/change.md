---
status: archived
roadmap_item: null
---

# Change: message-contracts-moved-enums

Source: issue #178 (review loop). Important (round 12): an enum that moved to another namespace, or out of a type, was only `enum-removed` and `enum-added`, while the property that uses it read as unchanged; a member dropped, renamed or renumbered in the same release passed the default gate. An enum that became a record of the same name was not reported on its properties either.

Scope: `src/layers/message-contracts` (`compare-contracts.ts`, `resolve-types.ts`), README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the command line tool and the real oasdiff, the old build against the new one.
