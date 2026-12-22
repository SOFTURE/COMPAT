---
status: archived
roadmap_item: null
---

# Change: client-usage-calls-hidden-in-jsx

Source: issue #178 (review loop). Important (round 2): a client function referenced after an apostrophe or a closing tag on a TSX line was not seen, so a called operation read as "not called" and its finding turned `safe`.

Scope: `src/layers/client-usage/read-typescript-client.ts`, `find-enum-branches.ts`, `find-sent-literals.ts`, `src/layers/persisted-enums/tokenize.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced each case by running the readers on a small input.
