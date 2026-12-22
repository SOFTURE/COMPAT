---
status: archived
roadmap_item: null
---

# Change: layers-round-ten-minors

Source: issue #178 (review loop). Minor (round 10): `IEquatable<T>` taken off a message was a removed base type (`breaking`), and a new project that starts with an older package version was a downgrade.

Scope: `src/layers/message-contracts/compare-contracts.ts`, `src/layers/dependencies` (`classify.ts`, `dependencies-layer.ts`), README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced both with the command line tool.
