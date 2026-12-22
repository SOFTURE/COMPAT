---
status: archived
roadmap_item: null
---

# Change: layers-round-thirteen

Source: issue #178 (review loop). Minor (round 13): a contract with `[MessageUrn]` was not compared with itself when the old one whose URN it takes goes; the config layer said that a compose service does not set a key that it sets; an optional method of an interface (`createPet?(body: Pet): Promise<void>`) stopped the call-site proof.

Scope: `src/layers/message-contracts/compare-contracts.ts`, `src/layers/config/classify.ts`, `src/layers/client-usage/find-sent-literals.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced each with the command line tool or the call-site reader.
