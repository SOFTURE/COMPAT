---
status: archived
roadmap_item: null
---

# Change: behaviour-incomplete-test-run

Source: issue #178 (review loop). Important: a test command that exited non-zero without a failed test case (a crashed host, a project that did not build) passed.

Scope: `src/layers/behaviour/stack-run.ts`, `behaviour-layer.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it by running the CLI or the layer.
