---
status: archived
roadmap_item: null
---

# Change: behaviour-retry-skipped-test

Source: issue #178 (review loop). Important (round 3): a failed test that a retry skipped counted as passed on the retry, so the gate passed.

Scope: `src/layers/behaviour/stack-run.ts`, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it with the built CLI.
