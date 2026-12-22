---
status: archived
roadmap_item: null
---

# Change: message-contracts-hidden-members

Source: issue #178 (review loop). Important (round 10): a wire property that a message renames with `[JsonPropertyName]`, ignores with `[JsonIgnore]` or implements explicitly stayed in the comparison under its old name when an interface or a base class declares the same member, so its removal from the wire passed the gate.

Scope: `src/layers/message-contracts` (`parse-contracts.ts`, `compare-contracts.ts`), README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the command line tool: the gate passed with exit code 0, and with exit code 1 for the same edit without the interface.
