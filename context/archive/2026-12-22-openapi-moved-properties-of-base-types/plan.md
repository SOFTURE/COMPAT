# Plan: openapi-moved-properties-of-base-types

Input: change.md. Complexity: small.

## Goal
1. A required property that moves between a base class and all its derived classes is no break.
2. It stays a break when a client can use the base class itself, when a derived type does not get the property, or when its type changes.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Every break of a moved property, and every break the aligned schemas do not show, is settled by the comparison with merged `allOf`.
- A base type counts as a value of its own when the mapping names it, when the discriminator is not required, or when NSwag wrote the spec without `x-abstract: true`; otherwise the mapping is taken as complete.

## Progress
- [x] Doubt rule and members of a base type
- [x] Tests: 14 with the real oasdiff; the 3 for a move that is no break fail without the fix, the others guard the real breaks
- [x] Gates: typecheck, lint, test (with the real oasdiff); language scan of the diff (no hits)
