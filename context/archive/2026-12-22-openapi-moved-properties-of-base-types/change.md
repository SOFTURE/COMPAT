---
status: archived
roadmap_item: null
---

# Change: openapi-moved-properties-of-base-types

Source: issue #178 (review loop). Important (round 9): a required property that moved between a polymorphic base class and all its derived classes failed the gate, although the README says that such a move is no break.

Scope: `src/layers/openapi/compare-specs.ts`, `src/layers/openapi/align-schemas.ts`, README, tests.
Out of scope: other behaviour; releasing, tagging, publishing or deploying.

## Notes
- research skipped: the review reproduced it through the CLI for a request (moved up) and a response (moved down); the table also showed it for a `oneOf` of types that inherit and for a base type with a `oneOf` of its own.
