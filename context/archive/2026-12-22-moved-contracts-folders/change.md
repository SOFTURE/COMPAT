---
status: archived
roadmap_item: null
---

# Change: moved-contracts-folders

Source: issue #178 (review loop). Important (round 18): when a release moved the folder of the message contracts and the globs followed it, every message counted as new, so a property dropped with the move was `safe` and the default gate passed.

Scope: `src/layers/message-contracts` (the new `moved-contracts.ts`), the new `src/layers/moved-files.ts` shared with `seed` and `sql-migrations`, notes of `config`, `dependencies`, `error-codes`, `outbound` and `openapi`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the command line tool; with the old globs the layer fails, which leads a team to change them.
