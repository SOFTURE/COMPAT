# Plan: client-usage-colon-parameters

Input: change.md. Complexity: small.

## Goal
1. `:petId` at the start of a path segment reads as a path parameter, like `{petId}` and a template hole.
2. Every gate in `context/workflow.json` passes.

## Decisions (auto)
- Only the start of a segment counts, so a custom verb (`{petId}:archive`, `pets:batchGet`) stays a literal.

## Progress
- [x] Path normalization
- [x] Tests: 5 cases, of which 2 fail without the fix and 3 guard the other forms
- [x] Gates: typecheck, lint, test, doctor; language scan of the diff (no hits)
