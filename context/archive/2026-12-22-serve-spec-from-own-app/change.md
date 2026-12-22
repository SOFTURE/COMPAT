---
status: archived
roadmap_item: null
---

# Change: serve-spec-from-own-app

Source: issue #178 (review loop). Important: a `serve` source with a fixed address could read the spec of another process, so both sides compared the same spec.

Scope: `src/layers/openapi/serve-spec.ts`, `src/process/background-process.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it by running the CLI or the layer.
