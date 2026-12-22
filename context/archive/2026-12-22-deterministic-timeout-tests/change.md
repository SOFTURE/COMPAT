---
status: archived
roadmap_item: null
---

# Change: deterministic-timeout-tests

Source: issue #178 (review loop). Important: tests of the polling timeouts depended on a local round trip finishing within 300 ms to 3 s, and failed on a busy machine.

Scope: tests only: `test/helpers/steerable-clock.ts`, `http-poll`, `serve-spec` and `behaviour` tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it by running the CLI or the layer.
