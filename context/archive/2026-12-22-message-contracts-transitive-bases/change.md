---
status: archived
roadmap_item: null
---

# Change: message-contracts-transitive-bases

Source: issue #178 (review loop). Important (round 8): a new base record between a message and `IEvent` was reported as `message-base-removed`, so an ordinary refactor failed the default gate once per message.

Scope: `src/layers/message-contracts`, the name pattern in `persisted-enums/tokenize.ts`, `commands/init.ts` (the same pattern), README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the command line tool: exit code 1 for a message that still implements the interface; so did a renamed type parameter, and a type name with a letter beyond ASCII failed the layer.
