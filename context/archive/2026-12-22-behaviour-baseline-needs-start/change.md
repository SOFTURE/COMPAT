---
status: archived
roadmap_item: null
---

# Change: behaviour-baseline-needs-start

Source: issue #178 (review loop). Important (round 8): `baseline: true` without `start` ran both cycles against the same external stack, so every failing test counted as already failing and the gate passed.

Scope: `src/layers/behaviour/config.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the built CLI.
