# Plan: openapi-settle-all-of-wrappers

Input: change.md. Complexity: small.

## Goal
1. A nullability change that oasdiff lowered inside an `allOf` is always a break: merging the branches loses `nullable: true` beside an `allOf`.
2. A required property that only moved below or out of an `allOf` wrapper is not a break when the merged specs show none.
3. A break of the request no longer confirms a refactoring of the response.
4. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- The module now answers one question for every change an `allOf` puts in doubt: break, no break, or not in doubt.
- `additionalProperties: false` is also recognised in its other YAML spellings.

## Progress
- [x] Settling by change kind and direction
- [x] Tests: 5 new with the real oasdiff; 4 fail without the fix
- [x] A comparison of 4 kinds of referenced schema in 5 wrapper shapes, both directions, for request and response: the class equals that of the same change without `allOf` in every pair
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
