# Plan: openapi-inclusive-bounds

Input: change.md. Complexity: small.

## Goal
1. A bound that includes its limit now is `safe` in a request and `breaking` in a response, as oasdiff rates the written specs.
2. A 3.0 and a 3.1 spec with the same bound are equal.
3. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Schemas are still merged with numeric bounds and written back in the 3.0 notation, unless both specs are 3.1: there the check ids of oasdiff, which accept entries name, stay as they are.
- A converted YAML spec keeps the version it declares.

## Progress
- [x] Notation of the resolved specs
- [x] Tests: 4 fail without the fix, 5 pin equal bounds across versions and the check ids of 3.1
- [x] Gates: typecheck, lint, test (with the real oasdiff), doctor; language scan of the diff (no hits)
