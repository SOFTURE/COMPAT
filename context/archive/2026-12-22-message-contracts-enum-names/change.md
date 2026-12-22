---
status: archived
roadmap_item: null
---

# Change: message-contracts-enum-names

Source: issue #178 (review loop). Minor (round 14): enums that merged, split or changed their name read as a changed type of each property, one lost member was reported twice, and `useDefaultPrefix: false` was ignored.

Scope: `src/layers/message-contracts` (`compare-contracts.ts`, `resolve-types.ts`, `parse-contracts.ts`), README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced each with the command line tool: two equal `Status` enums merged into one gave three `breaking` type changes, although only the members travel.
