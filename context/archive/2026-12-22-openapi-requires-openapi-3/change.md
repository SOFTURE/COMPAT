---
status: archived
roadmap_item: null
---

# Change: openapi-requires-openapi-3

Source: issue #178 (review loop). Important (round 2): a Swagger 2.0 document, or any JSON that is no spec, compared as "no change", so breaking changes passed.

Scope: `src/layers/openapi/spec-document.ts`, `spec-source.ts`, `serve-spec.ts`, `src/commands/init.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it by running the CLI.
