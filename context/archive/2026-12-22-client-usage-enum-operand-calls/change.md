---
status: archived
roadmap_item: null
---

# Change: client-usage-enum-operand-calls

Source: issue #178 (review loop). Important (round 3): an index access or comparison that reads the exposed enum property through a call, parentheses or a fallback (`COLORS[order.status.toLowerCase()]`, `LABELS[order.status ?? "Other"]`) was not seen as a branch, so `enum-member-exposed-added` turned `safe`.

Scope: `src/layers/client-usage/find-enum-branches.ts`, `src/layers/client-usage/read-typescript-client.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it by running the scanner on common component code.
