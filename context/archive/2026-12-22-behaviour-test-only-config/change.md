---
status: archived
roadmap_item: null
---

# Change: behaviour-test-only-config

Source: issue #178 (review loop). Important: `behaviour` with only a `test` command, which the README allows, failed with an unexpected error.

Scope: `src/layers/behaviour/behaviour-layer.ts`, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it by running the CLI or the layer.
