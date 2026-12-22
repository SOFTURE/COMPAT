---
status: archived
roadmap_item: null
---

# Change: client-layers-false-alarms-round-two

Source: issue #178 (review loop). Findings of review round 2 that gave false alarms or misread less common input in the client-usage, error-codes and config layers.

Scope: `src/layers/client-usage`, `src/layers/error-codes/scope.ts`, `src/layers/config/compose-*.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced each case by running the readers on a small input.
