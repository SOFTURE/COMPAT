# Plan: client-usage-property-path-steps

Input: change.md. Complexity: small.

## Goal
1. Every segment of a property path is consumed by a type that makes exactly that segment; anything left over is no proof.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- `items` needs an array and `additionalProperties` a map; `allOf[...]` is dropped, since each of its parts describes the same value.
- Every other keyword segment proves nothing, also when a property has that name.
- The slashes inside `allOf[#/components/schemas/Pet]` separate no segments, so a referenced part of an allOf is followed now.

## Progress
- [x] Arrays and maps in the type reader, steps through the types, segments of the path
- [x] Tests: 19 fail without the fix; one compares all 30 forms with the output of the real oasdiff
- [x] README
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
